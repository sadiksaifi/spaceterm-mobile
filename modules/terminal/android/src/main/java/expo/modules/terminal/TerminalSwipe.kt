package expo.modules.terminal

import android.view.View
import android.widget.OverScroller
import kotlin.math.max
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.SwipePhase

/**
 * Turns vertical swipes into whole rows for the program that asked for the wheel, as a list would
 * move its content: a finger moving down asks for older rows. After the finger lifts, the rows
 * keep coming as the swipe slows, at the system's friction, until a touch stops them.
 */
class TerminalSwipe(private val host: View) {
  /** Told of each swipe's rows, positive toward older ones, and where the finger is. */
  var onRows: ((Int, SwipePhase, Float, Float) -> Unit)? = null
  /** The height of a row, in pixels. */
  var rowHeight: () -> Float = { 1f }

  /** Whether swipes make rows. Rows still coasting stop when they no longer do. */
  var takes = false
    set(value) {
      field = value
      if (!value) stopCoasting(ended = true)
    }

  /** Rows the finger moved that make no whole row yet. */
  private var pending = 0f
  private var x = 0f
  private var y = 0f
  private val scroller = OverScroller(host.context)
  private var coasting = false
  /** Where the coast's scroller was at the last frame. */
  private var coasted = 0
  private val coast = object : Runnable {
    override fun run() = coastFrame()
  }

  /** Starts a swipe whose finger moved `dy` pixels, down toward older rows, to `x`, `y`. */
  fun begin(dy: Float, x: Float, y: Float) {
    pending = 0f
    move(dy, SwipePhase.BEGAN, x, y)
  }

  fun move(dy: Float, x: Float, y: Float) = move(dy, SwipePhase.MOVED, x, y)

  /** Ends the swipe as the finger lifts, coasting on at `velocity`, in pixels a second, if any. */
  fun end(dy: Float, x: Float, y: Float, velocity: Float) {
    move(dy, SwipePhase.ENDED, x, y)
    if (velocity == 0f || !takes) return
    move(0f, SwipePhase.COAST_BEGAN, x, y)
    coasted = 0
    scroller.fling(0, 0, 0, velocity.roundToInt(), 0, 0, Int.MIN_VALUE, Int.MAX_VALUE)
    coasting = true
    host.postOnAnimation(coast)
  }

  /** Ends the swipe as the touch is taken away, with no coast. */
  fun cancel() = move(0f, SwipePhase.ENDED, x, y)

  /** Stops rows coasting, as a finger lands. Whether any were. */
  fun catch(): Boolean {
    val caught = coasting
    stopCoasting(ended = true)
    return caught
  }

  /** Stops a swipe's rows, as when the terminal goes. */
  fun stop() = stopCoasting(ended = false)

  private fun coastFrame() {
    if (!coasting) return
    if (!scroller.computeScrollOffset()) return stopCoasting(ended = true)
    val now = scroller.currY
    move((now - coasted).toFloat(), SwipePhase.COASTED, x, y)
    coasted = now
    if (scroller.isFinished) stopCoasting(ended = true) else host.postOnAnimation(coast)
  }

  private fun stopCoasting(ended: Boolean) {
    if (!coasting) return
    coasting = false
    scroller.abortAnimation()
    host.removeCallbacks(coast)
    if (ended) move(0f, SwipePhase.COAST_ENDED, x, y)
  }

  /** Sends the whole rows `dy` pixels make with what is pending, and keeps the rest. */
  private fun move(dy: Float, phase: SwipePhase, x: Float, y: Float) {
    this.x = x
    this.y = y
    pending += dy / max(rowHeight(), 1f)
    val rows = pending.toInt()
    pending -= rows
    // A phase that starts or ends a swipe goes even without a row: the program hears its edges.
    if (rows == 0 && (phase == SwipePhase.MOVED || phase == SwipePhase.COASTED)) return
    onRows?.invoke(rows, phase, x, y)
  }
}
