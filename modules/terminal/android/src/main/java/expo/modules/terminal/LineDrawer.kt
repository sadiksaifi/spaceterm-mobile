package expo.modules.terminal

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.os.Build
import androidx.annotation.RequiresApi
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import uniffi.spaceterm_mobile.ImageLayer
import uniffi.spaceterm_mobile.LineKind
import uniffi.spaceterm_mobile.TerminalLine

/**
 * Draws one of a terminal's lines onto a canvas whose origin is the line's top-left, as both the
 * live terminal and a Pane's snapshot draw theirs: backgrounds, Find's matches, underlines with
 * the links' and overlines, text, then strikethroughs, each in its cells. Lengths are in pixels.
 */
class LineDrawer(val metrics: CellMetrics, val symbols: TerminalSymbols) {
  /** Where the first column starts. */
  var left = 0f
  /**
   * The screen's columns. An edge-to-edge line's background out to the last one colors the margin
   * out to `right`.
   */
  var columns = 0
  /** The line's right edge: the view's side. */
  var right = 0f
  /** The line's height, which its background fills. */
  var height = metrics.height
  /**
   * The height every line drawn with this one has at least, which the lines under the text fit
   * in: see `underline`. A card's lines are a pixel taller or shorter than the text's height.
   */
  var room = metrics.height
  /** The text's baseline from the line's top. */
  var baseline = metrics.baseline
  /** Whether blinking text and lines show: in the first half of each blink, or when nothing blinks. */
  var blinkVisible = true

  private val fill = Paint().apply { style = Paint.Style.FILL }
  private val stroke = Paint().apply {
    style = Paint.Style.STROKE
    isAntiAlias = true
  }
  private val text = Paint().apply {
    isAntiAlias = true
    isSubpixelText = true
    textSize = metrics.size
    // Each character keeps its own cell, as on Desktop: no ligatures across cells.
    fontFeatureSettings = "'liga' 0, 'calt' 0"
  }
  private val rect = RectF()
  private val wave = Path()

  /**
   * Draws `line`. `images` draws what goes under the backgrounds, under the text and over it, each
   * as its turn comes.
   */
  fun draw(line: TerminalLine, canvas: Canvas, images: ((ImageLayer) -> Unit)? = null) {
    drawBackgrounds(line, canvas, images)
    drawForeground(line, canvas, images)
  }

  /**
   * Draws what goes under `line`'s text: its backgrounds and Find's matches, over the images under
   * them. Lines drawn in two passes, each line's backgrounds before any line's text, let a glyph
   * that reaches past its line keep its ink over the next line's background.
   */
  fun drawBackgrounds(line: TerminalLine, canvas: Canvas, images: ((ImageLayer) -> Unit)? = null) {
    images?.invoke(ImageLayer.BELOW_BACKGROUND)
    drawFills(line, canvas)
    // Find's matches stay in their cells.
    for (found in line.found) {
      fill.color = argb(found.color)
      canvas.drawRect(span(found.start.toInt(), found.len.toInt(), rect), fill)
    }
  }

  /**
   * The line's backgrounds alone, `height` tall. A program's full-width row colors the margins
   * beside it too, out to the screen's sides, so it looks edge to edge. Any other line keeps its
   * margins. The first line of all, when it is such a row, is drawn this way again over the room
   * above it, up to the top app bar.
   */
  fun drawFills(line: TerminalLine, canvas: Canvas) {
    for (background in line.backgrounds) {
      val start = background.start.toInt()
      val length = background.len.toInt()
      span(start, length, rect)
      if (line.edgeToEdge && start == 0) rect.left = 0f
      if (line.edgeToEdge && start + length >= columns) rect.right = max(rect.right, right)
      fill.color = argb(background.color)
      canvas.drawRect(rect, fill)
    }
  }

  /** Draws `line`'s text, symbols and lines, with the images under and over the text. */
  fun drawForeground(line: TerminalLine, canvas: Canvas, images: ((ImageLayer) -> Unit)? = null) {
    images?.invoke(ImageLayer.BELOW_TEXT)
    drawLines(line, over = false, canvas)
    for (run in line.text) {
      if (!shows(run.blinking)) continue
      // Box drawing, blocks and Powerline separators fill their cells, so they join across rows.
      if (!run.perCell) {
        val cells = span(run.column.toInt(), run.width.toInt(), rect)
        if (symbols.draw(run.text, cells, argb(run.color), canvas)) continue
      }
      drawText(
        run.text, x(run.column.toInt()), run.perCell, run.color,
        metrics.typeface(run.bold, run.italic), canvas
      )
    }
    drawLines(line, over = true, canvas)
    images?.invoke(ImageLayer.ABOVE_TEXT)
  }

  /** The thickness of an underline or a strikethrough. */
  val thickness: Float get() = max(1f, (metrics.height / 16).roundToInt().toFloat())

  /**
   * Where an underline's top is: low enough to clear the text, with room for a double or curly
   * underline under it in the shortest line, `room`. So it keeps the same place under the text
   * on every line, and none cuts it short.
   */
  val underline: Float get() = min(baseline + thickness, room - thickness * 3)

  /** Where column `column` starts. */
  fun x(column: Int): Float = left + column * metrics.width

  /**
   * `length` cells from column `start`, the line's height, on whole pixels, so cells side by side
   * meet with no seam. Written into `into`, which it returns.
   */
  fun span(start: Int, length: Int, into: RectF = RectF()): RectF {
    into.set(pixel(x(start)), 0f, pixel(x(start + length)), height)
    return into
  }

  private fun pixel(x: Float): Float = x.roundToInt().toFloat()

  /** Hidden in the blink's other half, as Desktop hides them. */
  private fun shows(blinking: Boolean) = !blinking || blinkVisible

  /** The line's underlines, its links' among them, and overlines, or with `over` its strikethroughs. */
  private fun drawLines(line: TerminalLine, over: Boolean, canvas: Canvas) {
    val thickness = thickness
    val underline = underline
    for (drawn in if (over) line.lines else line.lines + line.links) {
      if ((drawn.kind == LineKind.STRIKETHROUGH) != over || !shows(drawn.blinking)) continue
      val cells = span(drawn.start.toInt(), drawn.len.toInt(), RectF())
      fill.color = argb(drawn.color)
      // Desktop's styles, in its proportions to the line's thickness.
      val bar = { y: Float, from: Float, width: Float ->
        canvas.drawRect(from, y, from + min(width, cells.right - from), y + thickness, fill)
      }
      val pattern = { on: Float, off: Float ->
        var x = cells.left
        while (x < cells.right) {
          bar(underline, x, on)
          x += on + off
        }
      }
      when (drawn.kind) {
        LineKind.UNDERLINE -> bar(underline, cells.left, cells.width())
        LineKind.DOUBLE_UNDERLINE -> {
          bar(underline, cells.left, cells.width())
          bar(underline + thickness * 2, cells.left, cells.width())
        }
        LineKind.DOTTED_UNDERLINE -> pattern(thickness, thickness)
        LineKind.DASHED_UNDERLINE -> pattern(thickness * 3, thickness * 2)
        LineKind.CURLY_UNDERLINE -> drawWave(cells, underline + thickness * 1.5f, thickness, drawn.color, canvas)
        LineKind.OVERLINE -> bar(0f, cells.left, cells.width())
        LineKind.STRIKETHROUGH -> bar((baseline * 0.65f).roundToInt().toFloat(), cells.left, cells.width())
      }
    }
  }

  /**
   * Draws a curly underline across `cells`, as Desktop's: a wave `thickness` thick around `center`,
   * rising and falling 0.8 of its thickness, one wave every nine thicknesses.
   */
  private fun drawWave(cells: RectF, center: Float, thickness: Float, color: UInt, canvas: Canvas) {
    val amplitude = thickness * 0.8f
    val wavelength = thickness * 9
    wave.rewind()
    wave.moveTo(cells.left, center)
    var x = cells.left + 1
    while (x <= cells.right) {
      val phase = (x - cells.left) / wavelength * 2 * PI.toFloat()
      wave.lineTo(x, center - sin(phase) * amplitude)
      x += 1
    }
    stroke.color = argb(color)
    stroke.strokeWidth = thickness
    canvas.save()
    canvas.clipRect(cells.left, 0f, cells.right, height)
    canvas.drawPath(wave, stroke)
    canvas.restore()
  }

  /**
   * Draws `text` from `x`, on `baseline` or the line's. Per cell, each character takes the next
   * column, from `typeface` where it has the character and from a font that has it otherwise.
   * Else the text is shaped as a whole.
   */
  fun drawText(
    text: String,
    x: Float,
    perCell: Boolean,
    color: UInt,
    typeface: Typeface,
    canvas: Canvas,
    baseline: Float = this.baseline
  ) {
    if (text.isEmpty()) return
    val paint = this.text
    paint.typeface = typeface
    paint.color = argb(color)
    if (!perCell) return canvas.drawText(text, x, baseline, paint)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return drawCells(text, x, typeface, canvas, baseline)
    // Printable ASCII takes exactly a cell in a monospaced face, so a stretch of it draws at once.
    var column = 0
    var index = 0
    var stretch = -1
    var stretchColumn = 0
    val flush = { end: Int ->
      if (stretch >= 0) canvas.drawText(text, stretch, end, x + stretchColumn * metrics.width, baseline, paint)
      stretch = -1
    }
    while (index < text.length) {
      val point = text.codePointAt(index)
      val count = Character.charCount(point)
      if (point in 0x21..0x7e) {
        if (stretch < 0) {
          stretch = index
          stretchColumn = column
        }
      } else {
        flush(index)
        if (point != ' '.code) {
          canvas.drawText(text, index, index + count, x + column * metrics.width, baseline, paint)
        }
      }
      index += count
      column += 1
    }
    flush(text.length)
  }

  /**
   * Draws `text` a character to a cell from `x` with each character's glyph, those from one font
   * at once, and as text the characters that have none.
   */
  @RequiresApi(Build.VERSION_CODES.S)
  private fun drawCells(text: String, x: Float, typeface: Typeface, canvas: Canvas, baseline: Float) {
    val glyphs = glyphs(typeface)
    if (ids.size < text.length) {
      ids = IntArray(text.length)
      positions = FloatArray(text.length * 2)
    }
    val ids = ids
    val positions = positions
    var font: Font? = null
    var count = 0
    var column = 0
    var index = 0
    while (index < text.length) {
      val point = text.codePointAt(index)
      val length = Character.charCount(point)
      val left = x + column * metrics.width
      if (point != ' '.code) {
        val glyph = glyphs.glyph(point)
        if (glyph == null || glyph.font !== font) {
          if (count > 0) canvas.drawGlyphs(ids, 0, positions, 0, count, font!!, this.text)
          count = 0
          font = glyph?.font
        }
        if (glyph == null) {
          canvas.drawText(text, index, index + length, left, baseline, this.text)
        } else {
          ids[count] = glyph.id
          positions[count * 2] = left + glyph.x
          positions[count * 2 + 1] = baseline + glyph.y
          count += 1
        }
      }
      index += length
      column += 1
    }
    if (count > 0) canvas.drawGlyphs(ids, 0, positions, 0, count, font!!, this.text)
  }

  /** Glyph IDs and their places for `drawCells`, kept from line to line. */
  private var ids = IntArray(0)
  private var positions = FloatArray(0)

  /** The glyphs of the faces this has drawn in. */
  private val faces = HashMap<Typeface, CellGlyphs>()

  @RequiresApi(Build.VERSION_CODES.S)
  private fun glyphs(typeface: Typeface): CellGlyphs =
    faces.getOrPut(typeface) { CellGlyphs.of(typeface, metrics.size) }
}

/** `0xRRGGBBAA` as Android's `0xAARRGGBB`. */
fun argb(rgba: UInt): Int = ((rgba shl 24) or (rgba shr 8)).toInt()
