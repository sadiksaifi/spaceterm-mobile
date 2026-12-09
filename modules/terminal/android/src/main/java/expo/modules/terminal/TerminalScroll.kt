package expo.modules.terminal

import android.graphics.Canvas
import android.os.Build
import android.view.View
import android.widget.EdgeEffect
import android.widget.OverScroller
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.Swipes
import uniffi.spaceterm_mobile.TerminalScreen

/**
 * Moves a terminal's view through its history as any Android list moves: under the finger pixel
 * by pixel, gliding on after a flick at the system's friction, and stretching at either end. Its
 * content is the Session's lines, from the oldest the view can show to the screen's last; `host`,
 * the view that draws them, draws the stretch and the scroll bar too.
 *
 * While the view follows the screen, it keeps the cursor's row in view, as when the keyboard
 * covers the bottom rows or the Session's grid is a larger client's, and the lines slide there
 * with the keyboard as it comes and goes. Each line the view's top moves to reaches the terminal,
 * which draws the lines around it before the finger gets there.
 */
class TerminalScroll(private val host: View) {
  /** Told the line at the view's top, fractions included, each time it may have moved. */
  var onTop: ((Double) -> Unit)? = null
  /** Told the line the view starts at now and the move's serial, for the terminal. */
  var onLine: ((ULong, ULong) -> Unit)? = null
  /** Told each time the person's move, or the glide after it, moves the view. */
  var onMoved: (() -> Unit)? = null
  /** Told when the person's move, and any glide after it, ends. */
  var onRest: (() -> Unit)? = null
  /** Told as a finger starts to move the view. */
  var onDrag: (() -> Unit)? = null

  /** A row's height, in pixels. A new one keeps the same line at the view's top. */
  var rowHeight = 1f
    set(value) {
      if (value == field || value <= 0) return
      val old = field
      field = value
      offset *= value / old
    }

  /** Where the grid lies in the view, in pixels. */
  var inset = Edges.ZERO

  /** Whether a vertical swipe moves the view: while the screen has history to move through. */
  val enabled: Boolean
    get() = screen?.place?.swipes == Swipes.HISTORY

  /** Whether the person is moving the view, or it glides on after them. */
  private val moving: Boolean
    get() = dragging || gliding

  /** Whether the view glides on after a flick: a touch now stops it rather than tapping. */
  private var gliding = false

  /** Whether a finger moves the view. */
  var dragging = false
    private set

  /** The line at the view's top, fractions included. */
  val top: Double
    get() = base.toDouble() + offset / rowHeight

  private var screen: TerminalScreen? = null
  /** The line at the content's top. It stays while the view moves, so the lines do too. */
  private var base: ULong = 0u
  /** How far the view's top is below `base`'s, in pixels. */
  private var offset = 0.0
  /** The last move sent, and its line. */
  private var serial: ULong = 0u
  private var sent: ULong? = null
  /** What the view kept in view when it last followed the screen. */
  private var kept: Kept? = null
  /** The slide on its way, as the keyboard moves the lines. */
  private var sliding: Slide? = null

  private val scroller = OverScroller(host.context)
  /** Where the glide's scroller was at the last frame. */
  private var glided = 0
  private val glide = object : Runnable {
    override fun run() = glideFrame()
  }
  private val topEdge = EdgeEffect(host.context)
  private val bottomEdge = EdgeEffect(host.context)

  /**
   * Takes the terminal's latest screen, `null` while it has none. Moves count on across that, as
   * the terminal's screens tell the last it made whichever Session they show.
   */
  fun show(next: TerminalScreen?) {
    val previous = screen
    screen = next
    if (next == null) {
      sliding = null
      sent = null
      kept = null
      return
    }
    val place = next.place
    if (previous?.place?.epoch != place.epoch || !enabled && moving) {
      // The lines are numbered anew, or no longer move: the view starts over where the terminal
      // has it.
      halt()
      if (previous?.place?.epoch != place.epoch) {
        // A slide on its way goes on over the same lines, which the new epoch may number anew.
        sliding = previous?.let { previous ->
          val shift = renumbered(previous, next)
          sliding?.let { it.copy(from = it.from + shift, to = it.to + shift) }
        }
        base = place.oldest
        sent = null
        kept = null
      }
    }
    if (moving) {
      sliding = null
      request()
    } else {
      settle()
    }
  }

  /** Starts over, as for another terminal, whose moves count from the first. */
  fun reset() {
    halt()
    show(null)
    serial = 0u
  }

  /** Fits the view's new size, insets, or row height. */
  fun layout() {
    if (!moving) settle()
  }

  /**
   * Slides the lines from line `from` at the view's top to where the view has them now, as the
   * keyboard moves them, so they go with it. `slide` moves them along.
   */
  fun beginSlide(from: Double) {
    // A slide on its way starts again, toward where it was going.
    val end = sliding?.to ?: top
    sliding = null
    if (abs(end - from) * rowHeight < 0.5) return move(offsetOf(end))
    sliding = Slide(from, end, 0.0)
    slide(0.0)
  }

  /** Moves a slide `fraction` of the way, from 0 to 1, where it ends. */
  fun slide(fraction: Double) {
    val slide = sliding
    if (slide == null || moving) {
      sliding = null
      return
    }
    sliding = if (fraction < 1) slide.copy(fraction = fraction) else null
    // Past the content's end at times: the keyboard going down shortens it at once.
    place(offsetOf(slide.from + (slide.to - slide.from) * fraction.coerceIn(0.0, 1.0)))
  }

  // The person's moves

  /**
   * Stops a glide, or catches a stretch, as a finger lands: it then moves the view whichever way
   * it goes. Whether it caught either.
   */
  fun catch(x: Float): Boolean {
    var caught = false
    if (gliding) {
      scroller.abortAnimation()
      host.removeCallbacks(glide)
      gliding = false
      caught = true
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val across = x / max(1, host.width)
      if (topEdge.distance != 0f) {
        topEdge.onPullDistance(0f, across)
        caught = true
      }
      if (bottomEdge.distance != 0f) {
        bottomEdge.onPullDistance(0f, 1 - across)
        caught = true
      }
    }
    if (caught) dragging = enabled
    return caught
  }

  /** Starts moving the view under a finger. */
  fun beginDrag() {
    if (!enabled) return
    dragging = true
    onDrag?.invoke()
  }

  /** Moves the view with a finger that moved `dy` pixels, down toward older lines, at `x`. */
  fun drag(dy: Float, x: Float) {
    if (!dragging) return
    var delta = -dy
    delta -= releaseStretch(delta, x)
    val target = offset + delta
    val (lowest, highest) = bounds()
    val clamped = min(max(target, lowest), highest)
    val past = (target - clamped).toFloat()
    if (past != 0f) pull(past, x)
    move(clamped)
  }

  /**
   * Lets the view go with the finger's `velocity`, in pixels a second, down toward older lines: it
   * glides on from a flick. A stretch springs back.
   */
  fun release(velocity: Float) {
    if (!dragging) return
    dragging = false
    val toward = -velocity
    var glides = toward != 0f
    if (!topEdge.isFinished) {
      topEdge.onRelease()
      glides = glides && toward > 0
    }
    if (!bottomEdge.isFinished) {
      bottomEdge.onRelease()
      glides = glides && toward < 0
    }
    host.postInvalidateOnAnimation()
    if (!glides) {
      settle()
      onRest?.invoke()
      return
    }
    glided = 0
    scroller.fling(0, 0, 0, toward.roundToInt(), 0, 0, Int.MIN_VALUE, Int.MAX_VALUE)
    gliding = true
    host.postOnAnimation(glide)
  }

  private fun glideFrame() {
    if (!gliding) return
    if (!scroller.computeScrollOffset()) return endGlide()
    val y = scroller.currY
    val target = offset + (y - glided)
    glided = y
    val (lowest, highest) = bounds()
    val clamped = min(max(target, lowest), highest)
    move(clamped)
    if (clamped != target) {
      // The glide's speed goes into the stretch at the end it reached.
      val speed = abs(scroller.currVelocity).roundToInt()
      (if (target < lowest) topEdge else bottomEdge).onAbsorb(speed)
      host.postInvalidateOnAnimation()
      scroller.abortAnimation()
      return endGlide()
    }
    if (scroller.isFinished) endGlide() else host.postOnAnimation(glide)
  }

  private fun endGlide() {
    gliding = false
    host.removeCallbacks(glide)
    settle()
    onRest?.invoke()
  }

  /**
   * Takes back as much of `delta`, in pixels toward newer lines, as a stretch the finger pulls
   * holds, as an Android list does before it moves again. How much it took.
   */
  private fun releaseStretch(delta: Float, x: Float): Float {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || delta == 0f) return 0f
    val height = max(1, host.height).toFloat()
    val across = x / max(1, host.width)
    val pulled = delta / height
    val taken = when {
      topEdge.distance != 0f -> -topEdge.onPullDistance(-pulled, across).also {
        if (topEdge.distance == 0f) topEdge.onRelease()
      }
      bottomEdge.distance != 0f -> bottomEdge.onPullDistance(pulled, 1 - across).also {
        if (bottomEdge.distance == 0f) bottomEdge.onRelease()
      }
      else -> 0f
    }
    if (taken != 0f) host.postInvalidateOnAnimation()
    return taken * height
  }

  /** Stretches the end the view is held at by `past` pixels, negative past the top. */
  private fun pull(past: Float, x: Float) {
    val height = max(1, host.height).toFloat()
    val across = x / max(1, host.width)
    if (past < 0) stretch(topEdge, -past / height, across) else stretch(bottomEdge, past / height, 1 - across)
    host.postInvalidateOnAnimation()
  }

  private fun stretch(edge: EdgeEffect, distance: Float, across: Float) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) edge.onPullDistance(distance, across) else edge.onPull(distance, across)
  }

  /** Draws a stretch at either end over `canvas`, the host's, after its content. */
  fun drawEdges(canvas: Canvas) {
    val width = host.width
    val height = host.height
    var more = false
    if (!topEdge.isFinished) {
      val saved = canvas.save()
      topEdge.setSize(width, height)
      more = topEdge.draw(canvas)
      canvas.restoreToCount(saved)
    }
    if (!bottomEdge.isFinished) {
      val saved = canvas.save()
      canvas.translate(-width.toFloat(), height.toFloat())
      canvas.rotate(180f, width.toFloat(), 0f)
      bottomEdge.setSize(width, height)
      more = bottomEdge.draw(canvas) || more
      canvas.restoreToCount(saved)
    }
    if (more) host.postInvalidateOnAnimation()
  }

  // The scroll bar, in pixels

  /** The content's height, from the oldest line the view can show. */
  val range: Int
    get() {
      val (lowest, highest) = bounds()
      return (highest - lowest).roundToInt() + host.height
    }

  /** How far the view's top is below the content's. */
  val position: Int
    get() = (offset - bounds().first).roundToInt().coerceAtLeast(0)

  // Where the view is

  /** The rows that fit whole between the insets. */
  private val fits: Int
    // A hair over, so a row that fits exactly still counts despite rounding.
    get() = max(1, (room + 0.001).toInt())

  /** How many rows the room between the insets holds, the part of one under the grid included. */
  private val room: Double
    get() = ((host.height - inset.top - inset.bottom) / rowHeight).toDouble()

  /**
   * The offsets the view may take: from the oldest line the view can show at its top to the
   * screen's last row at the grid's bottom, or the screen's top row at the grid's top when the
   * screen is shorter than the grid. The grid's bottom is its last whole row's, so the room under
   * it stays the same as the Machine catches up with a grid of another size.
   */
  private fun bounds(): Pair<Double, Double> {
    val screen = screen ?: return 0.0 to 0.0
    val place = screen.place
    val lowest = (place.oldest - base).toLong().toDouble() * rowHeight
    val rows = max(0, screen.rows.toInt() - fits).toDouble() * rowHeight
    val end = (place.screen - base).toLong().toDouble() * rowHeight + rows + host.height
    return lowest to max(lowest, end - host.height)
  }

  /**
   * Brings the view to where the terminal has it, unless the person's last move is still on its
   * way there. A view that follows the screen keeps the cursor's row in view.
   */
  private fun settle() {
    // A slide on its way settles from where it ends, then goes on toward where the view now does.
    val slide = sliding ?: return arrive()
    move(offsetOf(slide.to))
    arrive()
    sliding = slide.copy(to = top)
    slide(slide.fraction)
  }

  /** Settles the view where it ends up, past any slide. */
  private fun arrive() {
    val screen = screen ?: return
    val place = screen.place
    if (base != place.oldest) {
      // Kept on the same lines while the oldest go.
      val shift = (place.oldest - base).toLong().toDouble() * rowHeight
      base = place.oldest
      offset -= shift
    }
    move(target(screen) ?: offset)
  }

  /**
   * Where the terminal has the view, or `null` to leave it: while the terminal has yet to make the
   * person's last move, and while the view the person moved still shows what it kept in view.
   */
  private fun target(screen: TerminalScreen): Double? {
    val place = screen.place
    if (place.swipes == Swipes.HISTORY && place.scroll != serial) return null
    if (place.top < place.screen) {
      kept = null
      return if (max(0.0, floor(top)).toULong() != place.top) offsetOf(place.top.toDouble()) else null
    }
    val now = Kept(screen.cursor?.line, place.screen, host.height - inset.top - inset.bottom)
    if (top >= place.screen.toDouble() && kept == now && place.swipes == Swipes.HISTORY) return null
    kept = now
    return offsetOf(following(screen))
  }

  /**
   * The line at the top that keeps the cursor's row in view while the view follows the screen.
   * Without a cursor, the screen's rows shown stay, as a program that hides it may still draw near
   * the top. A screen shorter than the view, as one about to grow to fit it, has the history
   * above it shown when its cursor is on its last row: the terminal grows such a screen by pulling
   * that history down, so the lines stay where they are when the grown screen comes.
   */
  private fun following(screen: TerminalScreen): Double {
    val place = screen.place
    val rows = screen.rows.toInt()
    val fits = fits
    val cursor = screen.cursor
    if (rows <= fits) {
      if (cursor == null || cursor.line - place.screen != (rows - 1).toULong()) return place.screen.toDouble()
      val history = min(place.screen - place.oldest, Int.MAX_VALUE.toULong()).toInt()
      return place.screen.toDouble() - min(fits - rows, history)
    }
    val shown = max(0.0, floor(top - place.screen.toDouble())).toInt()
    val row = cursor?.let { (it.line - place.screen).toInt() + 1 - fits } ?: shown
    return place.screen.toDouble() + min(max(0, row), rows - fits)
  }

  /**
   * How much further on `next`'s epoch numbers the lines `previous` showed: the cursor's line is
   * the same, or else the screen's end.
   */
  private fun renumbered(previous: TerminalScreen, next: TerminalScreen): Double {
    val before = previous.cursor?.line ?: (previous.place.screen + previous.rows.toULong())
    val after = next.cursor?.line ?: (next.place.screen + next.rows.toULong())
    return after.toLong().toDouble() - before.toLong().toDouble()
  }

  /** The offset that puts line `line` at the view's top. */
  private fun offsetOf(line: Double): Double = (line - base.toDouble()) * rowHeight

  /** Whether lines `first` through `last` all show between the insets, under the grid included. */
  fun shows(first: ULong, last: ULong): Boolean =
    first.toDouble() >= floor(top) && last.toDouble() + 1 <= top + room

  /**
   * Moves the view the least that shows lines `first` through `last`, or as many of them as fit
   * from `first`, as a Find step shows its match. The person's own move goes on undisturbed.
   */
  fun reveal(first: ULong, last: ULong) {
    if (!enabled || moving || shows(first, last)) return
    val start = first.toDouble()
    val target = if (start < top) start else min(start, last.toDouble() + 1 - fits)
    sliding = null
    move(offsetOf(target))
    request()
  }

  /** Scrolls by `pixels`, positive toward newer lines, as a drag near an edge does. */
  fun nudge(pixels: Double) {
    val before = offset
    sliding = null
    move(offset + pixels)
    if (offset == before) return
    request()
    onMoved?.invoke()
  }

  /** Moves the view to `to`, within the content, and tells the terminal when the person moved it. */
  private fun move(to: Double) {
    val (lowest, highest) = bounds()
    place(min(max(to, lowest), highest))
  }

  /** Puts the view at `to`, wherever that is. */
  private fun place(to: Double) {
    offset = to
    onTop?.invoke(top)
    if (moving) {
      request()
      onMoved?.invoke()
    }
  }

  /** Tells the terminal the line the view starts at, when it moved to another. */
  private fun request() {
    val place = screen?.place ?: return
    if (place.swipes != Swipes.HISTORY) return
    val line = max(0.0, floor(top)).toULong().coerceIn(place.oldest, place.screen)
    if (line == sent) return
    sent = line
    serial += 1u
    onLine?.invoke(line, serial)
  }

  /** Stops the person's move or the glide after it. */
  private fun halt() {
    dragging = false
    if (gliding) {
      scroller.abortAnimation()
      host.removeCallbacks(glide)
      gliding = false
    }
  }

  /** A slide from the line at the view's top `from` to `to`, `fraction` of the way there. */
  private data class Slide(val from: Double, val to: Double, val fraction: Double)

  /** What the view kept in view when it last followed the screen. */
  private data class Kept(val cursor: ULong?, val screen: ULong, val room: Float)
}
