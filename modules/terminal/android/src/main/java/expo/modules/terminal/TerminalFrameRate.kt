package expo.modules.terminal

import android.app.Activity
import android.os.SystemClock
import android.view.Display
import android.view.View

/**
 * The display's fastest refresh rate, which a terminal's window asks for while its lines move: as
 * a touch scrolls or flings them, the keyboard slides, or screens come one after another. Once
 * they have stood still a while, the window leaves the rate to the system again, which slows the
 * display down for a still or slowly changing terminal, as ProMotion does on iOS.
 *
 * The window asks rather than the lines' view: a view's own request goes unheard where the system
 * leaves views' frame rate requests off, as on the Nothing Phone (2), and a touch scroll there
 * runs at the system's usual rate.
 */
internal class TerminalFrameRate(private val view: View, private val activity: () -> Activity?) {
  /** When the lines last moved, and last drew, in uptime milliseconds. */
  private var moved = 0L
  private var drawn = Long.MIN_VALUE / 2
  private var fast = false
  private val settle = Runnable { settle() }

  /** Draws in a row, each soon after the one before. */
  private var streak = 0

  /**
   * The lines drew. Draws in a row, each soon after the one before, are motion, unlike a blink, a
   * key's echo or a line of slow output, which can draw twice at once.
   */
  fun drew() {
    val now = SystemClock.uptimeMillis()
    streak = if (now - drawn < MOTION) streak + 1 else 0
    drawn = now
    if (streak >= MOTION_DRAWS) move(now)
  }

  /** A touch came down on the lines, which it may move from its next frame on. */
  fun touched() = move(SystemClock.uptimeMillis())

  /** Leaves the rate to the system, as when the terminal no longer shows. */
  fun stop() {
    view.removeCallbacks(settle)
    if (!fast) return
    fast = false
    ask(view, fast = false, activity())
  }

  private fun move(now: Long) {
    moved = now
    if (fast) return
    fast = true
    ask(view, fast = true, activity())
    view.postDelayed(settle, STILL)
  }

  private fun settle() {
    val still = SystemClock.uptimeMillis() - moved
    if (still < STILL) {
      view.postDelayed(settle, STILL - still)
      return
    }
    stop()
  }

  companion object {
    /** Draws closer together than this, in milliseconds, are motion. */
    private const val MOTION = 50L
    /** How many such draws after the first are motion. */
    private const val MOTION_DRAWS = 3
    /** How long the lines stand still before the window lets go, in milliseconds. */
    private const val STILL = 1000L

    private val moving = HashSet<View>()

    /** The fastest rate `display` refreshes at in its current resolution, 60 without a display. */
    fun fastest(display: Display?): Float {
      val size = display?.mode ?: return 60f
      return display.supportedModes
        .filter { it.physicalWidth == size.physicalWidth && it.physicalHeight == size.physicalHeight }
        .maxOfOrNull { it.refreshRate } ?: size.refreshRate
    }

    /** Asks for the fastest rate in `activity`'s window while any terminal `view` on it is `fast`. */
    private fun ask(view: View, fast: Boolean, activity: Activity?) {
      if (fast) moving.add(view) else moving.remove(view)
      val window = activity?.window ?: return
      val rate = if (moving.isEmpty()) 0f else fastest(view.display)
      val attributes = window.attributes
      if (attributes.preferredRefreshRate == rate) return
      attributes.preferredRefreshRate = rate
      window.attributes = attributes
    }
  }
}
