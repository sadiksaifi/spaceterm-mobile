package expo.modules.terminal

import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.VelocityTracker
import android.view.ViewConfiguration
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sign
import uniffi.spaceterm_mobile.PointerPhase
import uniffi.spaceterm_mobile.TerminalLink

/**
 * Sorts the touches on a terminal. Once a finger moves past the system's touch slop, a vertical
 * swipe moves the view through history, or makes rows for the program that asked for the wheel;
 * a program that tracks the mouse takes any other drag as a drag of its button from where the
 * finger came down, and a tap as a click. A touch and hold that stays put selects text, and so do
 * a double and a triple tap while taps are not the program's; a touch on a Selection's handle
 * drags it. A touch that lands while the view glides, or while rows coast, stops them and taps
 * nothing; one while there is a Selection or its toolbar only clears them. A tap on a web link opens
 * it, the whole link shown pressed while the finger is on it, whatever the program tracks; the
 * finger moving or holding lets the link go, so the touch scrolls or selects as anywhere else.
 * Other touches are left to the views under it, so a plain tap still raises the keyboard. Touches
 * that start at the screen's edges are the system's, for Back.
 */
class TerminalTouch(
  context: Context,
  private val host: View,
  private val scroll: TerminalScroll,
  private val swipe: TerminalSwipe,
  private val selection: TextSelection
) {
  /** Whether taps and drags go to the program. */
  var takesPointer = false
  /** Told of each tap and drag for the program as it presses, moves and lets go, and where. */
  var onPointer: ((PointerPhase, Float, Float) -> Unit)? = null
  /** Told of each finger that comes down. */
  var onTouch: (() -> Unit)? = null
  /** Told as the terminal takes a touch it left to the views under it so far, as a hold does. */
  var onTake: (() -> Unit)? = null
  /** The web link under `x`, `y`, in the terminal's coordinates, if any. */
  var linkAt: (Float, Float) -> TerminalLink? = { _, _ -> null }
  /** Told of the link a tap opens. */
  var onOpenLink: ((TerminalLink) -> Unit)? = null

  /**
   * Whether this touch stopped a glide or coasting rows, so it taps nothing: the terminal takes it
   * as it lands, so the keyboard does not come up either.
   */
  private var caught = false

  private val configuration = ViewConfiguration.get(context)
  private val slop = configuration.scaledTouchSlop
  private val slowestFling = configuration.scaledMinimumFlingVelocity.toFloat()
  private val fastestFling = configuration.scaledMaximumFlingVelocity.toFloat()
  private val doubleTapSlop = configuration.scaledDoubleTapSlop
  private var tracker: VelocityTracker? = null

  private enum class Kind { UNDECIDED, SCROLL, SWIPE, DRAG, HOLD, HANDLE, OTHER }
  private var kind = Kind.UNDECIDED
  /** Whether the terminal takes this touch from the views under it. */
  private var owned = false
  private var pointer = MotionEvent.INVALID_POINTER_ID
  private var downTime = -1L
  private var downX = 0f
  private var downY = 0f
  private var lastX = 0f
  private var lastY = 0f

  /** The taps so far in a run of quick taps in one place, this touch's included, up to 3. */
  private var taps = 0
  /** When and where the last tap lifted. */
  private var tapUp = Long.MIN_VALUE / 2
  private var tapX = 0f
  private var tapY = 0f
  /** The cell the run's first tap landed on, which its second and third select at. */
  private var firstTap: Spot? = null
  /** Whether this touch came while there was a Selection or its toolbar, which it only clears. */
  private var clears = false
  /** Whether the keyboard was up as this touch came down, so a tap on the cursor offers Paste. */
  private var typing = false
  /** The link this touch came down on, shown pressed until the finger lifts, moves or holds. */
  private var link: TerminalLink? = null
  /** Whether this touch came down on a link, so it is no tap for the keyboard or the program. */
  private var onLink = false
  private val held = Runnable { held() }
  private val tappedCursor = Runnable { selection.offerPasteAtCursor() }

  /**
   * Follows `event`, in the terminal's coordinates, whether it comes before the views under the
   * terminal see it or after they left the touch. Whether the terminal takes the touch from them.
   */
  fun handle(event: MotionEvent): Boolean {
    val action = event.actionMasked
    // The views under it left the touch from its start: it already came here before them.
    if (action == MotionEvent.ACTION_DOWN && event.downTime == downTime) return owned
    (tracker ?: VelocityTracker.obtain().also { tracker = it }).addMovement(event)
    // A touch the terminal took without a move since, as a hold that stays put, is still its own
    // as it lifts, so the views under it are cancelled rather than tapped.
    val taken = owned
    when (action) {
      MotionEvent.ACTION_DOWN -> down(event)
      MotionEvent.ACTION_POINTER_DOWN -> follow(event, event.actionIndex)
      MotionEvent.ACTION_POINTER_UP -> if (event.getPointerId(event.actionIndex) == pointer) {
        follow(event, if (event.actionIndex == 0) 1 else 0)
      }
      MotionEvent.ACTION_MOVE -> moved(event)
      MotionEvent.ACTION_UP -> up(event)
      MotionEvent.ACTION_CANCEL -> cancel()
    }
    return owned || taken && (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL)
  }

  private fun down(event: MotionEvent) {
    downTime = event.downTime
    tracker?.clear()
    tracker?.addMovement(event)
    pointer = event.getPointerId(0)
    downX = event.x
    downY = event.y
    lastX = downX
    lastY = downY
    val glided = scroll.catch(downX)
    caught = swipe.catch() || glided
    onTouch?.invoke()
    host.removeCallbacks(tappedCursor)
    val quick = event.eventTime - tapUp <= ViewConfiguration.getDoubleTapTimeout() &&
      max(abs(downX - tapX), abs(downY - tapY)) <= doubleTapSlop
    taps = if (quick && taps < 3) taps + 1 else 1
    if (taps == 1) firstTap = selection.cellAt(downX, downY)
    typing = selection.typing()
    clears = selection.takesTap
    if (!caught && selection.grab(downX, downY)) {
      kind = Kind.HANDLE
      owned = true
      return
    }
    kind = if (glided && scroll.dragging) Kind.SCROLL else Kind.UNDECIDED
    owned = caught || clears
    // A tap on a link opens it, rather than raising the keyboard or clicking for the program.
    onLink = false
    if (!owned) {
      link = linkAt(downX, downY)?.also {
        onLink = true
        // A tap on a link starts no run of taps, nor counts in one.
        taps = 0
        owned = true
        selection.pressed = it
      }
    }
    if (!caught) host.postDelayed(held, ViewConfiguration.getLongPressTimeout().toLong())
  }

  /** A finger held in place: it selects the word under it, and the touch is the terminal's. */
  private fun held() {
    if (kind != Kind.UNDECIDED) return
    releaseLink()
    kind = Kind.HOLD
    owned = true
    onTake?.invoke()
    selection.hold(lastX, lastY)
  }

  /** Follows the finger at `index` from here on, as when the one followed lifts. */
  private fun follow(event: MotionEvent, index: Int) {
    // A second finger is no touch and hold, nor a tap on a link.
    host.removeCallbacks(held)
    releaseLink()
    if (index >= event.pointerCount) return
    pointer = event.getPointerId(index)
    lastX = event.getX(index)
    lastY = event.getY(index)
    tracker?.clear()
  }

  private fun moved(event: MotionEvent) {
    val index = event.findPointerIndex(pointer)
    if (index < 0) return
    val x = event.getX(index)
    val y = event.getY(index)
    if (kind == Kind.HOLD || kind == Kind.HANDLE) {
      lastX = x
      lastY = y
      return selection.drag(x, y)
    }
    if (kind == Kind.UNDECIDED) {
      val dx = x - downX
      val dy = y - downY
      lastX = x
      lastY = y
      if (max(abs(dx), abs(dy)) <= slop) return
      host.removeCallbacks(held)
      releaseLink()
      decide(abs(dy) > abs(dx), x, y)
      // From the slop's edge, so the lines do not jump by it.
      if (kind == Kind.SCROLL || kind == Kind.SWIPE) lastY = downY + sign(dy) * slop
      if (kind == Kind.SWIPE) {
        swipe.begin(y - lastY, x, y)
        lastX = x
        lastY = y
        return
      }
    }
    when (kind) {
      Kind.SCROLL -> scroll.drag(y - lastY, x)
      Kind.SWIPE -> swipe.move(y - lastY, x, y)
      Kind.DRAG -> onPointer?.invoke(PointerPhase.MOTION, x, y)
      else -> Unit
    }
    lastX = x
    lastY = y
  }

  private fun decide(vertical: Boolean, x: Float, y: Float) {
    owned = true
    kind = when {
      vertical && scroll.enabled -> Kind.SCROLL.also { scroll.beginDrag() }
      vertical && swipe.takes -> Kind.SWIPE
      takesPointer -> Kind.DRAG.also {
        onPointer?.invoke(PointerPhase.PRESS, downX, downY)
        onPointer?.invoke(PointerPhase.MOTION, x, y)
      }
      else -> Kind.OTHER
    }
    // The toolbar steps aside while the lines move, and comes back once they stop.
    if (kind == Kind.SCROLL || kind == Kind.SWIPE) selection.suspendToolbar()
  }

  private fun up(event: MotionEvent) {
    host.removeCallbacks(held)
    val index = event.findPointerIndex(pointer).coerceAtLeast(0)
    val x = event.getX(index)
    val y = event.getY(index)
    val tracker = tracker
    tracker?.computeCurrentVelocity(1000, fastestFling)
    val velocity = tracker?.getYVelocity(pointer) ?: 0f
    val fling = if (abs(velocity) >= slowestFling) velocity else 0f
    when (kind) {
      Kind.SCROLL -> scroll.release(fling)
      Kind.SWIPE -> {
        swipe.end(y - lastY, x, y, fling)
        selection.rest()
      }
      Kind.DRAG -> onPointer?.invoke(PointerPhase.RELEASE, x, y)
      Kind.HOLD, Kind.HANDLE -> selection.release(x, y, cancelled = false)
      Kind.UNDECIDED -> {
        val link = link
        if (link != null) onOpenLink?.invoke(link) else if (!caught && !onLink) tapped(event.eventTime, x, y)
      }
      Kind.OTHER -> Unit
    }
    finish()
  }

  /**
   * A tap at `x`, `y`: the second of a run selects a word and the third the line, where the first
   * landed, while taps are not the program's. Otherwise it clears a Selection, goes to the program
   * as a click, or, on the cursor while the keyboard was up, offers Paste unless another tap comes.
   */
  private fun tapped(time: Long, x: Float, y: Float) {
    tapUp = time
    tapX = downX
    tapY = downY
    val firstTap = firstTap
    when {
      taps >= 2 && !takesPointer && firstTap != null -> selection.tapped(firstTap, taps)
      clears -> selection.tappedOnce()
      takesPointer -> {
        onPointer?.invoke(PointerPhase.PRESS, x, y)
        onPointer?.invoke(PointerPhase.RELEASE, x, y)
      }
      typing && selection.onCursor(x, y) ->
        host.postDelayed(tappedCursor, ViewConfiguration.getDoubleTapTimeout().toLong())
    }
  }

  private fun cancel() {
    host.removeCallbacks(held)
    when (kind) {
      Kind.HOLD, Kind.HANDLE -> selection.release(lastX, lastY, cancelled = true)
      Kind.SCROLL -> scroll.release(0f)
      Kind.SWIPE -> swipe.cancel()
      Kind.DRAG -> onPointer?.invoke(PointerPhase.RELEASE, lastX, lastY)
      else -> Unit
    }
    finish()
  }

  private fun releaseLink() {
    if (link == null) return
    link = null
    selection.pressed = null
  }

  private fun finish() {
    releaseLink()
    kind = Kind.UNDECIDED
    owned = false
    pointer = MotionEvent.INVALID_POINTER_ID
    tracker?.recycle()
    tracker = null
  }
}
