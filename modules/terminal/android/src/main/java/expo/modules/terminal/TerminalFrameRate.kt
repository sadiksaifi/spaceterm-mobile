package expo.modules.terminal

import android.app.Activity
import android.view.Display
import android.view.View

/**
 * The display's fastest refresh rate, which the window asks for while any terminal shows on it, as
 * the Machine sends screens that often and a flick moves the lines on every refresh. A view's own
 * frame rate request does not lift a touch scroll past the system's usual rate on every device.
 */
internal object TerminalFrameRate {
  private val showing = HashSet<View>()

  /** The fastest rate `display` refreshes at in its current resolution, 60 without a display. */
  fun fastest(display: Display?): Float = fastestMode(display)?.refreshRate ?: 60f

  /** Asks for the fastest rate while the terminal `view` is `shown`, in `activity`'s window. */
  fun show(view: View, shown: Boolean, activity: Activity?) {
    if (shown) showing.add(view) else showing.remove(view)
    val window = activity?.window ?: return
    val mode = if (showing.isEmpty()) 0 else fastestMode(view.display)?.modeId ?: 0
    val attributes = window.attributes
    if (attributes.preferredDisplayModeId == mode) return
    attributes.preferredDisplayModeId = mode
    window.attributes = attributes
  }

  private fun fastestMode(display: Display?): Display.Mode? {
    val size = display?.mode ?: return null
    return display.supportedModes
      .filter { it.physicalWidth == size.physicalWidth && it.physicalHeight == size.physicalHeight }
      .maxByOrNull { it.refreshRate }
  }
}
