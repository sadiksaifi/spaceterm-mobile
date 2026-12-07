package expo.modules.terminal

import android.content.res.AssetManager
import android.graphics.Paint
import android.graphics.Typeface
import kotlin.math.ceil
import kotlin.math.roundToInt

/** The terminal's faces and the size of one cell, in pixels. */
class CellMetrics(faces: Faces, val size: Float) {
  val regular: Typeface = faces.regular
  val bold: Typeface = faces.bold
  val italic: Typeface = faces.italic
  val boldItalic: Typeface = faces.boldItalic
  val width: Float
  val height: Float
  /** From a cell's top to its text's baseline. */
  val baseline: Float

  init {
    val paint = Paint().apply {
      typeface = regular
      textSize = size
    }
    width = paint.measureText("M")
    val font = paint.fontMetrics
    val ascent = -font.ascent
    val descent = font.descent
    // Whole pixels, so rows meet on pixel boundaries.
    height = ceil((ascent + descent + font.leading) * 1.1f)
    baseline = ((height - ascent - descent) / 2 + ascent).roundToInt().toFloat()
  }

  fun typeface(bold: Boolean, italic: Boolean): Typeface = when {
    bold && italic -> boldItalic
    bold -> this.bold
    italic -> this.italic
    else -> regular
  }

  /**
   * The app's own faces, the ones SpaceTerm Desktop draws its terminal in: see app.config.ts. The
   * system's monospaced font stands in for one the app lacks.
   */
  class Faces private constructor(
    val regular: Typeface,
    val bold: Typeface,
    val italic: Typeface,
    val boldItalic: Typeface
  ) {
    companion object {
      @Volatile private var loaded: Faces? = null

      /** Read once per process: each read of a font file makes a new typeface. */
      fun load(assets: AssetManager): Faces = loaded ?: synchronized(this) {
        loaded ?: run {
          fun face(name: String, style: Int) = try {
            Typeface.createFromAsset(assets, "fonts/JetBrainsMonoNerdFont-$name.ttf")
          } catch (_: RuntimeException) {
            Typeface.create(Typeface.MONOSPACE, style)
          }
          Faces(
            face("Regular", Typeface.NORMAL),
            face("Bold", Typeface.BOLD),
            face("Italic", Typeface.ITALIC),
            face("BoldItalic", Typeface.BOLD_ITALIC)
          ).also { loaded = it }
        }
      }
    }
  }
}
