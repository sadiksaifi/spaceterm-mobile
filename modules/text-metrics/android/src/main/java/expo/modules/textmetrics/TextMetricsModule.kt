package expo.modules.textmetrics

import android.content.ComponentCallbacks
import android.content.Context
import android.content.res.Configuration
import androidx.compose.material3.Typography
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlin.math.roundToInt

/** The system's settings text is measured at, and how many changes of them the module heard of. */
private class Settings(val configuration: Configuration, val revision: Int)

class TextMetricsModule : Module() {
  // The settings the last `onTextSizeChange` told of, which every measure reads.
  @Volatile private var settings: Settings? = null
  private var callbacks: ComponentCallbacks? = null

  override fun definition() = ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermTextMetrics")

    Events("onTextSizeChange")

    OnCreate {
      val app = appContext.reactContext?.applicationContext ?: return@OnCreate
      settings = Settings(Configuration(app.resources.configuration), 0)
      // A change of the font or display size starts the activity again, but this module and the
      // app's JavaScript live on, so they hear of it here.
      val heard = object : ComponentCallbacks {
        override fun onConfigurationChanged(next: Configuration) {
          val before = settings
          val changed = before == null ||
            before.configuration.fontScale != next.fontScale ||
            before.configuration.densityDpi != next.densityDpi
          val revision = (before?.revision ?: 0) + if (changed) 1 else 0
          settings = Settings(Configuration(next), revision)
          if (changed) sendEvent("onTextSizeChange", emptyMap<String, Any>())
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

    Function("revision") { settings?.revision ?: 0 }

    // See `measureCompose` in index.ts.
    Function("measure") { typography: String, titles: List<Title> ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val style = textStyle(typography)
      val now = settings ?: Settings(context.resources.configuration, 0)
      val current = Measure(context, now.configuration)
      val standard = Measure(context, Configuration(now.configuration).apply { fontScale = 1f })
      mapOf(
        "revision" to now.revision,
        "standard" to standard.lineHeight(style).toDouble(),
        "lines" to titles.map { title ->
          val (height, above) = current.line(title.text, title.width, style)
          mapOf("height" to height.toDouble(), "above" to above.toDouble())
        },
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

/** A title and the width, in dp, it has to show in. */
class Title : Record {
  @Field val text: String = ""

  @Field val width: Double = 0.0
}

/** Compose's text layout at `configuration`'s font scale and density, in dp. */
private class Measure(context: Context, configuration: Configuration) {
  private val configured = context.createConfigurationContext(configuration)
  private val density = Density(configured)
  private val measurer = TextMeasurer(createFontFamilyResolver(configured), density, LayoutDirection.Ltr)

  /** The height of a line of Latin text in `style`, which sets its own line height. */
  fun lineHeight(style: TextStyle): Float =
    measurer.measure(AnnotatedString("A"), style, maxLines = 1, softWrap = false).size.height / density.density

  /**
   * The height `text` takes as Compose's `Text` lays it out in `style` at `width`, on one line
   * ended with an ellipsis where it is cut, and how far its glyphs reach above the top of that
   * line. The style keeps its line height for every script, and a font taller than the style's
   * draws past it: as far as the same line laid out without the style's line height, where the
   * fonts set the height, reaches past the baseline further.
   */
  fun line(text: String, width: Double, style: TextStyle): Pair<Float, Float> {
    val constraints = Constraints(maxWidth = (width * density.density).roundToInt().coerceAtLeast(0))
    fun layout(style: TextStyle) = measurer.measure(
      AnnotatedString(text),
      style,
      overflow = TextOverflow.Ellipsis,
      softWrap = true,
      maxLines = 1,
      constraints = constraints,
    )
    val set = layout(style)
    val own = layout(style.copy(lineHeight = TextUnit.Unspecified))
    val above = maxOf(own.firstBaseline - set.firstBaseline, 0f)
    val bottom = maxOf(set.size.height.toFloat(), set.firstBaseline + own.size.height - own.firstBaseline)
    return (above + bottom) / density.density to above / density.density
  }
}

private class UnknownTypographyException(name: String) :
  CodedException("'$name' is not a Material typography style this module measures")
