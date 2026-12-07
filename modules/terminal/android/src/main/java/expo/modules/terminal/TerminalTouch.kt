package expo.modules.terminal

import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sign

/**
 * Sorts the touches on a terminal. Once a finger moves past the system's touch slop, a vertical
 * swipe moves the view through history, and any other drag goes nowhere. A touch that lands while
 * the view glides stops it and taps nothing. Other touches are left to the views under it, so a
 * plain tap still raises the keyboard. Touches that start at the screen's edges are the system's,
 * for Back.
 */
class TerminalTouch(context: Context, private val scroll: TerminalScroll) {
  /** Told of each finger that comes down. */
  var onTouch: (() -> Unit)? = null

  /**
   * Whether this touch stopped a glide, so it taps nothing: the terminal takes it
   * as it lands, so the keyboard does not come up either.
   */
  private var caught = false

  private val configuration = ViewConfiguration.get(context)
  private val slop = configuration.scaledTouchSlop
  private val slowestFling = configuration.scaledMinimumFlingVelocity.toFloat()
  private val fastestFling = configuration.scaledMaximumFlingVelocity.toFloat()
  private var tracker: VelocityTracker? = null

  private enum class Kind { UNDECIDED, SCROLL, OTHER }
  private var kind = Kind.UNDECIDED
  /** Whether the terminal takes this touch from the views under it. */
  private var owned = false
  private var pointer = MotionEvent.INVALID_POINTER_ID
  private var downTime = -1L
  private var downX = 0f
  private var downY = 0f
  private var lastY = 0f

  /**
   * Follows `event`, in the terminal's coordinates, whether it comes before the views under the
   * terminal see it or after they left the touch. Whether the terminal takes the touch from them.
   */
  fun handle(event: MotionEvent): Boolean {
    val action = event.actionMasked
    // The views under it left the touch from its start: it already came here before them.
    if (action == MotionEvent.ACTION_DOWN && event.downTime == downTime) return owned
    (tracker ?: VelocityTracker.obtain().also { tracker = it }).addMovement(event)
    when (action) {
      MotionEvent.ACTION_DOWN -> down(event)
      MotionEvent.ACTION_POINTER_DOWN -> follow(event, event.actionIndex)
      MotionEvent.ACTION_POINTER_UP -> if (event.getPointerId(event.actionIndex) == pointer) {
        follow(event, if (event.actionIndex == 0) 1 else 0)
      }
      MotionEvent.ACTION_MOVE -> moved(event)
      MotionEvent.ACTION_UP -> up()
      MotionEvent.ACTION_CANCEL -> cancel()
    }
    return owned
  }

  private fun down(event: MotionEvent) {
    downTime = event.downTime
    tracker?.clear()
    tracker?.addMovement(event)
    pointer = event.getPointerId(0)
    downX = event.x
    downY = event.y
    lastY = downY
    caught = scroll.catch(downX)
    onTouch?.invoke()
    kind = if (caught && scroll.dragging) Kind.SCROLL else Kind.UNDECIDED
    owned = caught
  }

  /** Follows the finger at `index` from here on, as when the one followed lifts. */
  private fun follow(event: MotionEvent, index: Int) {
    if (index >= event.pointerCount) return
    pointer = event.getPointerId(index)
    lastY = event.getY(index)
    tracker?.clear()
  }

  private fun moved(event: MotionEvent) {
    val index = event.findPointerIndex(pointer)
    if (index < 0) return
    val x = event.getX(index)
    val y = event.getY(index)
    if (kind == Kind.UNDECIDED) {
      val dx = x - downX
      val dy = y - downY
      if (max(abs(dx), abs(dy)) <= slop) return
      decide(abs(dy) > abs(dx))
      // From the slop's edge, so the lines do not jump by it.
      if (kind == Kind.SCROLL) lastY = downY + sign(dy) * slop
    }
    if (kind == Kind.SCROLL) scroll.drag(y - lastY, x)
    lastY = y
  }

  private fun decide(vertical: Boolean) {
    owned = true
    kind = if (vertical && scroll.enabled) Kind.SCROLL.also { scroll.beginDrag() } else Kind.OTHER
  }

  private fun up() {
    val tracker = tracker
    tracker?.computeCurrentVelocity(1000, fastestFling)
    val velocity = tracker?.getYVelocity(pointer) ?: 0f
    val fling = if (abs(velocity) >= slowestFling) velocity else 0f
    if (kind == Kind.SCROLL) scroll.release(fling)
    finish()
  }

  private fun cancel() {
    if (kind == Kind.SCROLL) scroll.release(0f)
    finish()
  }

  private fun finish() {
    kind = Kind.UNDECIDED
    owned = false
    pointer = MotionEvent.INVALID_POINTER_ID
    tracker?.recycle()
    tracker = null
  }
}
