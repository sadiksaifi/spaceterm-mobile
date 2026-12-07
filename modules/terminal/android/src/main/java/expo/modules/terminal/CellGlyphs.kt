package expo.modules.terminal

import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.text.PositionedGlyphs
import android.graphics.text.TextRunShaper
import android.os.Build
import androidx.annotation.RequiresApi

/**
 * The glyph each character draws with in a face at a size, shaped once, so text whose characters
 * each take a cell draws straight from glyphs at the cells' places. Shaping text each time it
 * draws costs more than all the rest of a line, and a full-screen program's lines are new text on
 * every screen. A character that does not come out as one plain glyph has none here and draws as
 * text instead.
 */
@RequiresApi(Build.VERSION_CODES.S)
internal class CellGlyphs private constructor(private val paint: Paint) {
  /** Printable ASCII's, by code point, each found on first use. */
  private val ascii = arrayOfNulls<Glyph>(128)
  private val asciiFound = BooleanArray(128)
  private val others = HashMap<Int, Glyph?>()
  private val buffer = CharArray(2)
  private val fonts = ArrayList<Font>()

  /** The glyph for `point`, or `null` when it draws as text. */
  fun glyph(point: Int): Glyph? {
    if (point < 128) {
      if (!asciiFound[point]) {
        ascii[point] = shape(point)
        asciiFound[point] = true
      }
      return ascii[point]
    }
    others[point]?.let { return it }
    if (others.containsKey(point)) return null
    // Characters not in the font have no end, so what is kept starts over past a bound.
    if (others.size >= LIMIT) others.clear()
    return shape(point).also { others[point] = it }
  }

  private fun shape(point: Int): Glyph? {
    val count = Character.toChars(point, buffer, 0)
    val shaped = TextRunShaper.shapeTextRun(buffer, 0, count, 0, count, 0f, 0f, false, paint)
    if (shaped.glyphCount() != 1 || !plain(shaped)) return null
    return Glyph(shaped.getGlyphId(0), font(shaped.getFont(0)), shaped.getGlyphX(0), shaped.getGlyphY(0))
  }

  /**
   * The one object kept for `font`. Each shaping gives a font object of its own, and glyphs draw
   * together only when theirs is the same.
   */
  private fun font(font: Font): Font = fonts.firstOrNull { it == font } ?: font.also { fonts += it }

  /**
   * Whether the glyph draws as it is in its font. Drawing glyphs applies no synthetic bold or
   * italic, so one that needs them draws as text. Before Android 15 that cannot be told, and only
   * the regular face, which never needs them, draws from glyphs.
   */
  private fun plain(shaped: PositionedGlyphs): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      return paint.typeface?.isBold != true && paint.typeface?.isItalic != true
    }
    return !shaped.getFakeBold(0) && !shaped.getFakeItalic(0) &&
      shaped.getWeightOverride(0) == PositionedGlyphs.NO_OVERRIDE &&
      shaped.getItalicOverride(0) == PositionedGlyphs.NO_OVERRIDE
  }

  /** Glyph `id` in `font`, offset `x`, `y` from its cell's pen position. */
  class Glyph(val id: Int, val font: Font, val x: Float, val y: Float)

  companion object {
    private const val LIMIT = 4096
    /** Shared by every terminal and snapshot, which all draw on the main thread. */
    private val faces = HashMap<Pair<Typeface, Float>, CellGlyphs>()

    /** The glyphs of `typeface` at `size` pixels. */
    fun of(typeface: Typeface, size: Float): CellGlyphs = faces.getOrPut(typeface to size) {
      CellGlyphs(
        Paint().apply {
          this.typeface = typeface
          textSize = size
        }
      )
    }
  }
}
