package expo.modules.terminal

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.icu.lang.UCharacter
import android.icu.lang.UProperty
import android.icu.text.BreakIterator
import android.os.Build
import android.view.View
import expo.modules.keyrow.Composing
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.CursorShape
import uniffi.spaceterm_mobile.TerminalCursor
import uniffi.spaceterm_mobile.TerminalImage
import uniffi.spaceterm_mobile.TerminalLine
import uniffi.spaceterm_mobile.TerminalScreen
import uniffi.spaceterm_mobile.TerminalSize

/** Space in from a view's sides, in pixels. */
data class Edges(val left: Float, val top: Float, val right: Float, val bottom: Float) {
  companion object {
    val ZERO = Edges(0f, 0f, 0f, 0f)
  }
}

/**
 * Draws a terminal's lines wherever the grid's top line is, fractions of a row included, so the
 * lines can move pixel by pixel. They run on past the grid at both ends, as a list's items run
 * into its padding: below it under the bars that float over the view, and above it up to `clip`,
 * the top app bar's edge, as the bar is opaque, fading out into the bar's color on the way. A screen wider than the view is cut at its right
 * edge. With no screen it draws nothing, so what is behind it shows. A scroll bar shows beside the
 * grid while the lines move, and `scroller`'s stretch at either end.
 */
class TerminalCanvas(context: Context) :
  // Its style turns on the vertical scroll bar, which a view made in code cannot turn on otherwise.
  View(context, null, 0, R.style.SpaceTermTerminalCanvas) {
  var metrics = CellMetrics(CellMetrics.Faces.load(context.assets), 13 * resources.displayMetrics.density)
    set(value) {
      field = value
      drawer = LineDrawer(value, symbols)
      invalidate()
    }

  /** Where the grid lies in the view. */
  var inset = Edges.ZERO
    set(value) {
      if (value == field) return
      field = value
      // The scroll bar runs beside the grid.
      setPadding(0, value.top.roundToInt(), 0, value.bottom.roundToInt())
      invalidate()
    }

  /** Where lines are cut above the grid, from the view's top. */
  var clip = 0f
    set(value) {
      if (value == field) return
      field = value
      invalidate()
    }

  /** The top app bar's color, as `0xRRGGBB`, which the gap above the grid fades from. */
  var fadeColor = 0
    set(value) {
      if (value == field) return
      field = value
      invalidate()
    }

  /** What moves the lines, for its scroll bar and stretch. */
  var scroller: TerminalScroll? = null

  /** The images the screen places. */
  val images = TerminalImages()

  /** Told each time the lines draw. */
  var drawn: (() -> Unit)? = null

  /** Drawn over the lines, under their fade, as the Selection is. */
  var overlay: ((Canvas) -> Unit)? = null

  /**
   * What an input method is composing, drawn over the lines from the cursor's cell as Desktop
   * draws it: underlined on the background, wrapping at the grid's edge, with a thin caret.
   */
  var composing: Composing? = null
    set(value) {
      if (value == field) return
      field = value
      invalidate()
    }

  /** The theme's text color, `0xRRGGBB`, which composed text takes. */
  var foreground = 0xffffffu
    set(value) {
      if (value == field) return
      field = value
      if (composing != null) invalidate()
    }

  var screen: TerminalScreen? = null
    private set

  /** The line at the grid's top: a fraction shows only part of that line. */
  var top = 0.0
    private set

  /**
   * The line rows are placed from, on whole pixels: the screen's top line when the first screen of
   * its epoch came. At that moment its rows lie where a snapshot's do, row for row, and after it a
   * line keeps its pixels as output arrives.
   */
  private var origin = 0.0

  private val symbols = TerminalSymbols(resources.displayMetrics.density)
  private var drawer = LineDrawer(metrics, symbols)
  private val recordings = LineRecordings()
  /** How lines were laid out when they were recorded. */
  private var recordedLayout: LineLayout? = null
  private val fill = Paint().apply { style = Paint.Style.FILL }
  private val cursorStroke = Paint().apply { style = Paint.Style.STROKE }
  private val cell = RectF()
  private val fadePaint = Paint()
  /** The color and ends `fadePaint`'s gradient was made for. */
  private var fadeKey: Triple<Int, Float, Float>? = null

  /**
   * Whether anything may blink: the terminal shows with the app in front, and animations are on.
   * Otherwise blinking text and the cursor show steadily.
   */
  var blinks = false
    set(value) {
      if (value == field) return
      field = value
      syncBlink()
    }

  /**
   * Whether a cursor the program asks to blink does: while the terminal takes typing, as on
   * Desktop while it has focus. A change starts the blink from its visible half.
   */
  var cursorBlinks = false
    set(value) {
      if (value == field) return
      field = value
      resetBlink()
      invalidate()
      syncBlink()
    }

  /** Whether blinking text and the blinking cursor show now: in the first half of each blink. */
  private var blinkVisible = true
  private var blinking = false
  private val blink = object : Runnable {
    override fun run() {
      blinkVisible = !blinkVisible
      invalidate()
      postDelayed(this, BLINK_INTERVAL)
    }
  }

  override fun onDetachedFromWindow() {
    resetBlink()
    recordings.keep(null)
    super.onDetachedFromWindow()
  }

  /** The rows that fit between the insets at the font's own height. */
  private val lines: Int
    get() = ((height - inset.top - inset.bottom) / metrics.height).toInt()

  /**
   * A row's height: the font's, stretched by the fraction of a row the whole rows would leave, so
   * the rows fill the room between the insets exactly and the grid ends where they do.
   */
  val rowHeight: Float
    get() {
      val room = height - inset.top - inset.bottom
      return if (lines >= 1) max(metrics.height, room / lines) else metrics.height
    }

  /** The grid that fits, or `null` without room for a terminal. */
  val grid: TerminalSize?
    get() {
      val columns = ((width - inset.left - inset.right) / metrics.width).toInt()
      val lines = lines
      if (columns < 2 || lines < 2) return null
      return TerminalSize(
        columns = min(columns, UShort.MAX_VALUE.toInt()).toUShort(),
        rows = min(lines, UShort.MAX_VALUE.toInt()).toUShort(),
        cellWidth = metrics.width.roundToInt().toUShort(),
        cellHeight = rowHeight.roundToInt().toUShort()
      )
    }

  /** Shows `next`. `scroll` tells where its lines are. */
  fun show(next: TerminalScreen?) {
    if (next != null && next.place.epoch != screen?.place?.epoch) origin = next.place.screen.toDouble()
    screen = next
    images.show(next)
    recordings.keep(next?.takeIf { it.lines.isNotEmpty() }?.let { it.first..it.first + (it.lines.size - 1).toULong() })
    // A scroll bar that shows against the screen's background, as iOS's indicator style.
    if (next != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val light = luminance(next.background) >= 0.5
      if (light != lightBackground) {
        lightBackground = light
        verticalScrollbarThumbDrawable?.setTint(if (light) Color.BLACK else Color.WHITE)
      }
    }
    syncBlink()
    invalidate()
  }

  /** Whether the scroll bar is tinted for a light background, or `null` before any. */
  private var lightBackground: Boolean? = null

  /** Shows the scroll bar a while, as the lines move. */
  fun showScrollBar() {
    awakenScrollBars()
  }

  override fun computeVerticalScrollRange(): Int = scroller?.range ?: height

  override fun computeVerticalScrollOffset(): Int = scroller?.position ?: 0

  override fun computeVerticalScrollExtent(): Int = height

  override fun draw(canvas: Canvas) {
    super.draw(canvas)
    // Over the lines, as the stretch on Android 12 and later stretches what the view drew.
    scroller?.drawEdges(canvas)
  }

  /** The cell under `x`, `y`, in cells from the screen's top-left, fractions included. */
  fun cell(x: Float, y: Float): Pair<Float, Float> {
    val column = (x - inset.left) / metrics.width
    val screenTop = (screen?.place?.screen ?: 0u).toDouble()
    val row = (y - inset.top) / rowHeight + top - screenTop
    return max(0f, column) to max(0f, row.toFloat())
  }

  /** Where line `line`'s row starts, from the view's top, on the pixel it is drawn from. */
  fun lineY(line: Double): Float = inset.top + (rowStart(line) - rowStart(top))

  /** Where line `line`'s row starts on the pixels the lines lie on, from `origin`'s. */
  private fun rowStart(line: Double): Int = ((line - origin) * rowHeight).roundToInt()

  /** The lines that show between the insets now, in part or whole, or `null` without room for any. */
  fun shownLines(): ULongRange? {
    val rows = (height - inset.top - inset.bottom) / rowHeight
    if (rows <= 0) return null
    val first = max(0.0, floor(top))
    val last = max(first, ceil(top + rows) - 1)
    return first.toULong()..last.toULong()
  }

  /** The line whose row is at `y`, from the view's top. */
  fun lineAt(y: Float): Long = floor((y - inset.top + rowStart(top)) / rowHeight + origin).toLong()

  /** Starts the blink again from its visible half, as typing does while the cursor blinks. */
  fun restartBlink() {
    if (!blinking || !cursorBlinks || screen?.cursor?.blinking != true) return
    resetBlink()
    startBlink()
  }

  /** Blinks while something on screen blinks and may, and stops otherwise, showing it. */
  private fun syncBlink() {
    val screen = screen
    val cursor = cursorBlinks && screen?.cursor?.blinking == true
    val lines = screen?.lines?.any { line -> line.text.any { it.blinking } || line.lines.any { it.blinking } } == true
    val next = blinks && (cursor || lines)
    if (next == blinking) return
    resetBlink()
    if (next) startBlink()
  }

  private fun resetBlink() {
    removeCallbacks(blink)
    blinking = false
    if (blinkVisible) return
    blinkVisible = true
    invalidate()
  }

  private fun startBlink() {
    blinking = true
    postDelayed(blink, BLINK_INTERVAL)
  }

  /** Shows the lines from `top`, the line at the grid's top, fractions included. */
  fun scroll(top: Double) {
    if (top == this.top) return
    this.top = top
    invalidate()
  }

  /** The cursor's cell where the lines are now, or `null` without a cursor. */
  fun cursorRect(): RectF? {
    val cursor = screen?.cursor ?: return null
    val left = inset.left + cursor.column.toInt() * metrics.width
    val y = inset.top + ((cursor.line.toDouble() - top) * rowHeight).toFloat()
    return RectF(left, y, left + max(1, cursor.width.toInt()) * metrics.width, y + rowHeight)
  }

  override fun onDraw(canvas: Canvas) {
    val screen = screen ?: return
    canvas.drawColor(argb(screen.background))
    val rowHeight = rowHeight
    val drawer = drawer
    drawer.left = inset.left
    drawer.columns = screen.columns.toInt()
    drawer.right = width.toFloat()
    drawer.blinkVisible = blinkVisible
    // The font's, centered in the stretched row on whole pixels.
    drawer.baseline = metrics.baseline + floor((rowHeight - metrics.height) / 2)
    // The offset from the grid's top is whole pixels, so text stays sharp while it moves.
    val offset = rowStart(top)
    val cursor = screen.cursor
    val grid = TerminalImages.Grid(inset.left, screen.columns.toInt(), metrics.width, rowHeight, origin)
    val layout = LineLayout(metrics, inset.left, width, screen.columns, rowHeight, origin)
    if (layout != recordedLayout) {
      recordedLayout = layout
      recordings.redraw()
    }
    canvas.save()
    canvas.clipRect(0f, clip, width.toFloat(), height.toFloat())
    var drawnLines: ULongRange? = null
    for ((index, line) in screen.lines.withIndex()) {
      val number = screen.first + index.toULong()
      val start = rowStart(number.toDouble())
      // Each row starts on a pixel and ends where the next row starts, so no seam shows between
      // them and the last one ends where the grid does.
      val lineHeight = rowStart(number.toDouble() + 1) - start.toFloat()
      val y = inset.top + (start - offset)
      if (y + lineHeight <= clip || y >= height) continue
      drawnLines = (drawnLines?.first ?: number)..number
      drawer.height = lineHeight
      canvas.save()
      canvas.translate(0f, y)
      canvas.clipRect(0f, 0f, width.toFloat(), lineHeight)
      val placed = images.on(number)
      val blinks = line.text.any { it.blinking } || line.lines.any { it.blinking }
      val key = LineKey(line, placed, placed?.let(images::ready), lineHeight, !blinks || blinkVisible)
      recordings.draw(canvas, number, key, width, lineHeight) { target ->
        drawer.draw(line, target, placed?.let { { layer -> images.draw(it, layer, number, lineHeight, grid, target) } })
      }
      if (cursor != null && cursor.line == number && (!cursor.blinking || !cursorBlinks || blinkVisible)) {
        drawCursor(canvas)
      }
      canvas.restore()
    }
    // A line out of sight may change unseen, and its recording would hold what it showed.
    recordings.keep(drawnLines)
    if (cursor != null) drawComposing(cursor, offset, canvas)
    overlay?.invoke(canvas)
    drawFade(canvas)
    canvas.restore()
    drawn?.invoke()
  }

  /**
   * Draws what is being composed from the cursor's row, `offset` pixels of the lines above the
   * grid's top.
   */
  private fun drawComposing(cursor: TerminalCursor, offset: Int, canvas: Canvas) {
    val composing = composing ?: return
    val screen = screen ?: return
    val layout = composedLayout(composing, cursor, screen.columns.toInt())
    val drawer = drawer
    val thickness = drawer.thickness
    val color = (foreground shl 8) or 0xffu
    for (drawn in layout.cells) {
      val number = cursor.line.toDouble() + drawn.row
      val start = rowStart(number)
      drawer.height = rowStart(number + 1) - start.toFloat()
      canvas.save()
      canvas.translate(0f, inset.top + (start - offset))
      val rect = drawer.span(drawn.column, drawn.width, cell)
      fill.color = argb(screen.background)
      canvas.drawRect(rect, fill)
      drawer.drawText(drawn.text, rect.left, false, color, metrics.regular, canvas)
      fill.color = argb(color)
      val underline = min(drawer.baseline + thickness, drawer.height - thickness * 3)
      canvas.drawRect(rect.left, underline, rect.right, underline + thickness, fill)
      canvas.restore()
    }
    val caret = cursor.line.toDouble() + layout.caretRow
    val top = rowStart(caret)
    val x = drawer.x(layout.caretColumn).roundToInt().toFloat()
    fill.color = argb(cursor.color)
    canvas.drawRect(
      x, inset.top + (top - offset), x + thickness,
      inset.top + (rowStart(caret + 1) - offset), fill
    )
  }

  /**
   * Fades the lines in the gap above the grid out into the top app bar, from the bar's color at its
   * edge to clear at the grid's top, so a line there shows neither cut nor whole.
   */
  private fun drawFade(canvas: Canvas) {
    if (inset.top <= clip) return
    val key = Triple(fadeColor, clip, inset.top)
    if (key != fadeKey) {
      fadeKey = key
      fadePaint.shader = fade(fadeColor, clip, inset.top)
    }
    canvas.drawRect(0f, clip, width.toFloat(), inset.top, fadePaint)
  }

  /** Draws the cursor on its line, whose top-left is the canvas's origin. */
  private fun drawCursor(canvas: Canvas) {
    val cursor = screen?.cursor ?: return
    val drawer = drawer
    val rect = drawer.span(cursor.column.toInt(), cursor.width.toInt(), cell)
    val thickness = drawer.thickness
    fill.color = argb(cursor.color)
    when (cursor.shape) {
      CursorShape.BLOCK -> {
        canvas.drawRect(rect, fill)
        if (!symbols.draw(cursor.text, rect, argb(cursor.textColor), canvas)) {
          drawer.drawText(
            cursor.text, rect.left, false, cursor.textColor,
            metrics.typeface(cursor.bold, cursor.italic), canvas
          )
        }
      }
      CursorShape.BAR -> canvas.drawRect(rect.left, 0f, rect.left + thickness * 2, drawer.height, fill)
      CursorShape.UNDERLINE ->
        canvas.drawRect(rect.left, drawer.height - thickness * 2, rect.right, drawer.height, fill)
      CursorShape.HOLLOW_BLOCK -> {
        cursorStroke.color = argb(cursor.color)
        cursorStroke.strokeWidth = thickness
        rect.inset(thickness / 2, thickness / 2)
        canvas.drawRect(rect, cursorStroke)
      }
    }
  }
}

/** What every line's recording is laid out by. */
private data class LineLayout(
  val metrics: CellMetrics,
  val left: Float,
  val width: Int,
  val columns: UShort,
  val rowHeight: Float,
  val origin: Double
)

/**
 * All that a line's recording shows: the line, the images on it and how many of them have their
 * pixels, its row's height, and whether its blinking text shows.
 */
private data class LineKey(
  val line: TerminalLine,
  val images: List<TerminalImage>?,
  val ready: Int?,
  val height: Float,
  val blinkShows: Boolean
)

/** One character of composed text, in its cells from the cursor's row. */
private class ComposedCell(val text: String, val row: Int, val column: Int, val width: Int)

/** Where each character of composed text goes, with the caret's cell. */
private class ComposedLayout(val cells: List<ComposedCell>, val caretRow: Int, val caretColumn: Int)

/**
 * Where each character of `composing` goes, from `cursor`'s cell: its row from the cursor's and its
 * column, wrapping at the grid's `columns` as Desktop's do, with the caret's cell.
 */
private fun composedLayout(composing: Composing, cursor: TerminalCursor, columns: Int): ComposedLayout {
  val columns = max(1, columns)
  var row = 0
  var column = min(cursor.column.toInt(), columns - 1)
  var caret: Pair<Int, Int>? = if (composing.caret == 0) row to column else null
  val cells = mutableListOf<ComposedCell>()
  val text = composing.text
  val characters = BreakIterator.getCharacterInstance().apply { setText(text) }
  var start = characters.first()
  var end = characters.next()
  while (end != BreakIterator.DONE) {
    val character = text.substring(start, end)
    val width = min(columns, cellsOf(character))
    if (column + width > columns) {
      row += 1
      column = 0
    }
    if (caret == null && composing.caret <= start) caret = row to column
    cells += ComposedCell(character, row, column, width)
    column += width
    if (caret == null && composing.caret <= end) caret = row to column
    start = end
    end = characters.next()
  }
  val (caretRow, caretColumn) = caret ?: (row to column)
  return ComposedLayout(cells, caretRow, caretColumn)
}

/**
 * The cells a character takes: two for East Asian wide characters and emoji, as a terminal gives
 * them, otherwise one.
 */
private fun cellsOf(character: String): Int {
  val scalar = character.codePointAt(0)
  val emoji = character.contains('\uFE0F') || if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
    UCharacter.hasBinaryProperty(scalar, UProperty.EMOJI_PRESENTATION)
  } else {
    scalar in 0x1f300..0x1faff
  }
  if (emoji) return 2
  return when (scalar) {
    in 0x1100..0x115f, in 0x2e80..0x303e, in 0x3041..0x33ff, in 0x3400..0x4dbf, in 0x4e00..0x9fff,
    in 0xa000..0xa4cf, in 0xac00..0xd7a3, in 0xf900..0xfaff, in 0xfe30..0xfe4f, in 0xff00..0xff60,
    in 0xffe0..0xffe6, in 0x20000..0x3fffd -> 2
    else -> 1
  }
}

/** How light `0xRRGGBBAA` is, from 0 to 1. */
private fun luminance(rgba: UInt): Double {
  val channel = { shift: Int -> ((rgba shr shift) and 0xffu).toDouble() / 255 }
  return 0.2126 * channel(24) + 0.7152 * channel(16) + 0.0722 * channel(8)
}

/** How much of a line shows at even steps from the top app bar's edge to the grid's top. */
private val FADE = floatArrayOf(0f, 0.08f, 0.3f, 0.65f, 1f)

/**
 * From `color`, `0xRRGGBB`, at `from` to clear at `to`, down the view, as iOS's fade into its
 * header: eased, so the lines thin out gently toward the bar.
 */
internal fun fade(color: Int, from: Float, to: Float): Shader {
  val rgb = color and 0xffffff
  val colors = FADE.map { (((1 - it) * 255).roundToInt() shl 24) or rgb }.toIntArray()
  return LinearGradient(0f, from, 0f, to, colors, null, Shader.TileMode.CLAMP)
}

/** Each half of a blink, in milliseconds, as on Desktop. */
private const val BLINK_INTERVAL = 600L
