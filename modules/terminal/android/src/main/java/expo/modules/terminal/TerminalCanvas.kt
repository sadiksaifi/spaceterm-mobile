package expo.modules.terminal

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.CursorShape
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
 * lines can move pixel by pixel. They run on below the grid, under the bars that float over the
 * view, but not into the gap above it: the top app bar is opaque, so a line there would show cut
 * and the first line would not be whole. A screen wider than the view is cut at its right edge.
 * With no screen it draws nothing, so what is behind it shows.
 */
class TerminalCanvas(context: Context) : View(context) {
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
      invalidate()
    }

  var screen: TerminalScreen? = null
    private set

  /** The line at the grid's top: a fraction shows only part of that line. */
  var top = 0.0
    private set

  private val symbols = TerminalSymbols(resources.displayMetrics.density)
  private var drawer = LineDrawer(metrics, symbols)
  private val fill = Paint().apply { style = Paint.Style.FILL }
  private val cursorStroke = Paint().apply { style = Paint.Style.STROKE }
  private val cell = RectF()

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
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

  /** The whole rows that show between the insets. */
  val fits: Int
    // Rounded, as stretched rows fill the room exactly.
    get() = max(1, ((height - inset.top - inset.bottom) / rowHeight + 0.001f).toInt())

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

  /** Shows `next`, from `top`, the line at the grid's top. */
  fun show(next: TerminalScreen?, top: Double) {
    screen = next
    this.top = top
    invalidate()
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
    // The font's, centered in the stretched row on whole pixels.
    drawer.baseline = metrics.baseline + floor((rowHeight - metrics.height) / 2)
    // The offset from the grid's top is whole pixels, so text stays sharp while it moves.
    val offset = (top * rowHeight).roundToInt()
    val cursor = screen.cursor
    canvas.save()
    canvas.clipRect(0f, inset.top, width.toFloat(), height.toFloat())
    for ((index, line) in screen.lines.withIndex()) {
      val number = screen.first + index.toULong()
      val start = (number.toDouble() * rowHeight).roundToInt()
      // Each row starts on a pixel and ends where the next row starts, so no seam shows between
      // them and the last one ends where the grid does.
      drawer.height = ((number.toDouble() + 1) * rowHeight).roundToInt() - start.toFloat()
      val y = inset.top + (start - offset)
      if (y + drawer.height <= inset.top || y >= height) continue
      canvas.save()
      canvas.translate(0f, y)
      canvas.clipRect(0f, 0f, width.toFloat(), drawer.height)
      drawer.draw(line, canvas)
      if (cursor != null && cursor.line == number) drawCursor(canvas)
      canvas.restore()
    }
    canvas.restore()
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
