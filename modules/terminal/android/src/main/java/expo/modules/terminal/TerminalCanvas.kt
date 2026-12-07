package expo.modules.terminal

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.os.Build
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

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  override fun onDetachedFromWindow() {
    resetBlink()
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
    screen = next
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
    val offset = (top * rowHeight).roundToInt()
    val cursor = screen.cursor
    canvas.save()
    canvas.clipRect(0f, clip, width.toFloat(), height.toFloat())
    for ((index, line) in screen.lines.withIndex()) {
      val number = screen.first + index.toULong()
      val start = (number.toDouble() * rowHeight).roundToInt()
      // Each row starts on a pixel and ends where the next row starts, so no seam shows between
      // them and the last one ends where the grid does.
      drawer.height = ((number.toDouble() + 1) * rowHeight).roundToInt() - start.toFloat()
      val y = inset.top + (start - offset)
      if (y + drawer.height <= clip || y >= height) continue
      canvas.save()
      canvas.translate(0f, y)
      canvas.clipRect(0f, 0f, width.toFloat(), drawer.height)
      drawer.draw(line, canvas)
      if (cursor != null && cursor.line == number && (!cursor.blinking || !cursorBlinks || blinkVisible)) {
        drawCursor(canvas)
      }
      canvas.restore()
    }
    drawFade(canvas)
    canvas.restore()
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
      val rgb = fadeColor and 0xffffff
      // As iOS's fade into its header: eased, so the lines thin out gently toward the bar.
      val colors = FADE.map { (((1 - it) * 255).roundToInt() shl 24) or rgb }.toIntArray()
      fadePaint.shader = LinearGradient(0f, clip, 0f, inset.top, colors, null, Shader.TileMode.CLAMP)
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

/** How light `0xRRGGBBAA` is, from 0 to 1. */
private fun luminance(rgba: UInt): Double {
  val channel = { shift: Int -> ((rgba shr shift) and 0xffu).toDouble() / 255 }
  return 0.2126 * channel(24) + 0.7152 * channel(16) + 0.0722 * channel(8)
}

/** How much of a line shows at even steps from the top app bar's edge to the grid's top. */
private val FADE = floatArrayOf(0f, 0.08f, 0.3f, 0.65f, 1f)

/** Each half of a blink, in milliseconds, as on Desktop. */
private const val BLINK_INTERVAL = 600L
