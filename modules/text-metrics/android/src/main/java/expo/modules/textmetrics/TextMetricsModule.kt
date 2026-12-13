package expo.modules.textmetrics

import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.sp
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TextMetricsModule : Module() {
  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermTextMetrics")

    // The height in dp of a line of Compose text of `fontSize` and `lineHeight` in sp, at the
    // font size the person chose and at the default one. Compose scales a large font size by less
    // than the font scale, and keeps the line height in proportion to the font size it draws.
    Function("lineHeight") { fontSize: Double, lineHeight: Double ->
      val context = appContext.currentActivity ?: appContext.reactContext
        ?: throw Exceptions.ReactContextLost()
      val density = Density(context)
      val font = with(density) { fontSize.toFloat().sp.toDp().value }
      mapOf("current" to lineHeight / fontSize * font, "standard" to lineHeight)
    }
  }
}
