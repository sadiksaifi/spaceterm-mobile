package expo.modules.textmetrics

import android.content.ComponentCallbacks
import android.content.Context
import android.content.res.Configuration
import androidx.compose.material3.Typography
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class TextMetricsModule : Module() {
  // The configuration the last `onTextSizeChange` told of, which every measure reads.
  @Volatile private var configuration: Configuration? = null
  private var callbacks: ComponentCallbacks? = null

  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermTextMetrics")

    Events("onTextSizeChange")

    OnCreate {
      val app = appContext.reactContext?.applicationContext ?: return@OnCreate
      configuration = Configuration(app.resources.configuration)
      // A change of the font or display size starts the activity again, but this module and the
      // app's JavaScript live on, so they hear of it here.
      val heard = object : ComponentCallbacks {
        override fun onConfigurationChanged(next: Configuration) {
          val before = configuration
          configuration = Configuration(next)
          if (before == null || before.fontScale != next.fontScale || before.densityDpi != next.densityDpi) {
            sendEvent("onTextSizeChange", emptyMap<String, Any>())
          }
        }

        @Deprecated("Deprecated in Java")
        override fun onLowMemory() = Unit
      }
      app.registerComponentCallbacks(heard)
      callbacks = heard
    }

    OnDestroy {
      val app = appContext.reactContext?.applicationContext
      callbacks?.let { app?.unregisterComponentCallbacks(it) }
      callbacks = null
    }

    // See `measureNames` in index.ts.
    Function("measure") { typography: String, texts: List<String> ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val style = textStyle(typography)
      val shown = configuration ?: context.resources.configuration
      val current = Measure(context, shown)
      val standard = Measure(context, Configuration(shown).apply { fontScale = 1f })
      var above = 0f
      var below = 0f
      for (text in texts) {
        val (up, down) = current.overflow(text, style)
        above = maxOf(above, up)
        below = maxOf(below, down)
      }
      mapOf(
        "current" to current.lineHeight(style).toDouble(),
        "standard" to standard.lineHeight(style).toDouble(),
        "above" to above.toDouble(),
        "below" to below.toDouble(),
      )
    }
  }

  private fun textStyle(typography: String): TextStyle = with(Typography()) {
    when (typography) {
      "titleSmall" -> titleSmall
      "titleMedium" -> titleMedium
      "bodySmall" -> bodySmall
      "bodyMedium" -> bodyMedium
      "labelMedium" -> labelMedium
      else -> throw UnknownTypographyException(typography)
    }
  }
}

/** Compose's text layout at `configuration`'s font scale and density, in dp. */
private class Measure(context: Context, configuration: Configuration) {
  private val configured = context.createConfigurationContext(configuration)
  private val density = Density(configured)
  private val measurer = TextMeasurer(createFontFamilyResolver(configured), density, LayoutDirection.Ltr)

  private fun layout(text: String, style: TextStyle) =
    measurer.measure(AnnotatedString(text), style, maxLines = 1, softWrap = false)

  /** The height of a line in `style`, which sets its own line height. */
  fun lineHeight(style: TextStyle): Float = layout("A", style).size.height / density.density

  /**
   * How far the fonts `text` falls back to reach above and below its line in `style`. The style's
   * line height keeps the line as high for every script, and a taller font draws past it: as far
   * as the text's line without the style's line height, where its fonts set the height, reaches
   * past the baseline further.
   */
  fun overflow(text: String, style: TextStyle): Pair<Float, Float> {
    if (text.isEmpty()) return 0f to 0f
    val set = layout(text, style)
    val own = layout(text, style.copy(lineHeight = TextUnit.Unspecified))
    val above = own.firstBaseline - set.firstBaseline
    val below = (own.size.height - own.firstBaseline) - (set.size.height - set.firstBaseline)
    return maxOf(above, 0f) / density.density to maxOf(below, 0f) / density.density
  }
}

private class UnknownTypographyException(name: String) :
  CodedException("'$name' is not a Material typography style this module measures")
