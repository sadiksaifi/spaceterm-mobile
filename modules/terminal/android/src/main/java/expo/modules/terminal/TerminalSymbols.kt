package expo.modules.terminal

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.SymbolPoint
import uniffi.spaceterm_mobile.SymbolShape
import uniffi.spaceterm_mobile.symbolShapes

/**
 * Box drawing, block elements, Braille, Powerline separators and sextants, drawn as the shapes
 * libspaceterm gives for them, which fill their cells as on SpaceTerm Desktop. Shapes lie on whole
 * pixels, so a cell's edges meet its neighbors' and a line runs on unbroken from cell to cell.
 */
class TerminalSymbols(density: Float) {
  /** A light line's thickness: a density-independent pixel, in pixels. */
  private val light = maxOf(1, density.roundToInt())
  private val fill = Paint().apply { style = Paint.Style.FILL }
  private val shape = Paint().apply {
    isAntiAlias = true
    style = Paint.Style.FILL
  }
  private val stroke = Paint().apply {
    isAntiAlias = true
    style = Paint.Style.STROKE
  }
  private val path = Path()

  /**
   * Draws `text` filling `cell` if it is one such character, and says whether it was. Its shapes
   * are a whole number of pixels tall, so in a cell whose height is not, as a card's rows are, they
   * are stretched to the cell's own height, to meet the next row's shapes at its bottom.
   */
  fun draw(text: String, cell: RectF, color: Int, canvas: Canvas): Boolean {
    // Longer text is never one, and is not asked of libspaceterm: a screen has a new run each time.
    if (text.isEmpty() || Character.charCount(text.codePointAt(0)) != text.length) return false
    val left = cell.left
    val top = cell.top
    val width = maxOf(1, cell.width().roundToInt())
    val height = maxOf(1, cell.height().roundToInt())
    val shapes = shapes(text, width, height) ?: return false
    val between = height.toFloat() != cell.height()
    if (between) {
      canvas.save()
      // Only above and below: a shape's sides may reach the next cell's, as a line across them.
      canvas.clipRect(left - width, top, left + width * 2, cell.bottom)
      canvas.scale(1f, cell.height() / height, left, top)
    }
    for (drawn in shapes) {
      when (drawn) {
        is SymbolShape.Rect -> {
          val alpha = drawn.alpha.toInt()
          fill.color = if (alpha == 255) color else withAlpha(color, alpha)
          val x = left + drawn.x.toInt()
          val y = top + drawn.y.toInt()
          canvas.drawRect(x, y, x + drawn.width.toInt(), y + drawn.height.toInt(), fill)
        }
        is SymbolShape.Polygon -> {
          shape.color = color
          canvas.drawPath(trace(drawn.points, left, top, close = true), shape)
        }
        is SymbolShape.Stroke -> {
          stroke.color = color
          stroke.strokeWidth = drawn.thickness.toFloat()
          canvas.save()
          canvas.clipRect(left, top, left + width, top + height)
          canvas.drawPath(trace(drawn.points, left, top, close = false), stroke)
          canvas.restore()
        }
      }
    }
    if (between) canvas.restore()
    return true
  }

  private fun trace(points: List<SymbolPoint>, left: Float, top: Float, close: Boolean): Path {
    path.rewind()
    for ((index, point) in points.withIndex()) {
      if (index == 0) path.moveTo(left + point.x, top + point.y) else path.lineTo(left + point.x, top + point.y)
    }
    if (close) path.close()
    return path
  }

  /**
   * The shapes for `text` in a cell `width` by `height` pixels, or `null` for text that is not one
   * such character, each asked of libspaceterm once.
   */
  private fun shapes(text: String, width: Int, height: Int): List<SymbolShape>? {
    val key = Key(text, width, height, light)
    known[key]?.let { return it.shapes }
    val shapes = symbolShapes(text, width.toUShort(), height.toUShort(), light.toUShort())
    // Text that is no symbol has no end, so what is kept starts over past a bound.
    if (known.size >= LIMIT) known.clear()
    known[key] = Kept(shapes)
    return shapes
  }

  private data class Key(val text: String, val width: Int, val height: Int, val light: Int)

  private class Kept(val shapes: List<SymbolShape>?)

  private companion object {
    /** Shared by every terminal and snapshot, which all draw on the main thread. */
    val known = HashMap<Key, Kept>()
    const val LIMIT = 2048
  }
}

/** `color`, `0xAARRGGBB`, at `alpha` of its own alpha, out of 255. */
private fun withAlpha(color: Int, alpha: Int): Int {
  val own = color ushr 24
  return ((own * alpha / 255) shl 24) or (color and 0xffffff)
}
