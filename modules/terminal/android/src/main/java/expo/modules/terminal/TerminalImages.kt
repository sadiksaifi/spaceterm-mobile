package expo.modules.terminal

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import com.sun.jna.Pointer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.ImageLayer
import uniffi.spaceterm_mobile.TerminalImage
import uniffi.spaceterm_mobile.TerminalPicture
import uniffi.spaceterm_mobile.TerminalScreen

/**
 * The images a screen places, each made once from the terminal's pixels while the screen shows it,
 * and let go of once it does not. Each draws at its cells, part by part as its lines draw, so it
 * moves with them through history.
 */
class TerminalImages {
  /** The pixels of an image a screen places, by the number its `TerminalImage` gives it. */
  var pixels: ((ULong) -> TerminalPicture?)? = null

  private val bitmaps = HashMap<ULong, Bitmap>()
  /** The images on each line the screen carries, in the order they draw. */
  private var lines = HashMap<ULong, MutableList<TerminalImage>>()
  private val paint = Paint().apply { isFilterBitmap = true }
  private val source = Rect()
  private val target = RectF()

  /** Takes `screen`'s images, making those it newly places and letting go of the rest. */
  fun show(screen: TerminalScreen?) {
    val images = screen?.images.orEmpty()
    val shown = images.mapTo(HashSet()) { it.image }
    val iterator = bitmaps.entries.iterator()
    while (iterator.hasNext()) {
      val (number, bitmap) = iterator.next()
      if (number in shown) continue
      bitmap.recycle()
      iterator.remove()
    }
    for (number in shown) {
      if (number in bitmaps) continue
      val picture = pixels?.invoke(number) ?: continue
      bitmap(picture)?.let { bitmaps[number] = it }
    }
    lines = HashMap()
    if (screen == null || images.isEmpty()) return
    val first = screen.first.toLong()
    val end = first + screen.lines.size
    for (image in images) {
      val cell = max(1, image.cellHeight.toInt()).toLong()
      val top = image.line + image.offsetY.toLong() / cell
      val bottom = image.line + (image.offsetY.toLong() + image.height.toLong() + cell - 1) / cell
      for (line in max(top, first) until min(bottom, end)) {
        lines.getOrPut(line.toULong()) { mutableListOf() }.add(image)
      }
    }
  }

  /** How many of `images` have their pixels made, and draw. */
  fun ready(images: List<TerminalImage>): Int = images.count { it.image in bitmaps }

  /** The images on line `line`, or `null` without any. */
  fun on(line: ULong): List<TerminalImage>? = lines[line]

  /**
   * Draws the part of each of `images` in `layer` that falls on line `line`, `height` tall, into
   * the line's `canvas`, from its top-left. Each lies where it does on the view whichever line
   * draws it, so its parts meet across lines; the grid's sides cut it, as Desktop's do. A line
   * starts on the pixel its row does and its part ends where the next line's starts, so no pixel
   * draws twice.
   */
  fun draw(
    images: List<TerminalImage>,
    layer: ImageLayer,
    line: ULong,
    height: Float,
    grid: Grid,
    canvas: Canvas
  ) {
    for (image in images) {
      if (image.layer != layer) continue
      val bitmap = bitmaps[image.image] ?: continue
      // Hardware bitmaps draw only on the screen, which is where the view draws.
      if (!canvas.isHardwareAccelerated && hardware(bitmap)) continue
      // The Machine's cell pixels, scaled to the cell drawn, stretched rows included.
      val across = grid.cellWidth / max(1, image.cellWidth.toInt())
      val down = grid.rowHeight / max(1, image.cellHeight.toInt())
      val lineTop = ((line.toDouble() - grid.origin) * grid.rowHeight).roundToInt()
      val left = (grid.left + image.column * grid.cellWidth + image.offsetX.toFloat() * across).roundToInt()
      val top = ((image.line.toDouble() - grid.origin) * grid.rowHeight - lineTop + image.offsetY.toDouble() * down).roundToInt()
      target.set(
        left.toFloat(), top.toFloat(),
        (left + image.width.toFloat() * across).roundToInt().toFloat(),
        (top + image.height.toDouble() * down).roundToInt().toFloat()
      )
      source.set(
        image.sourceX.toInt(), image.sourceY.toInt(),
        (image.sourceX + image.sourceWidth).toInt(), (image.sourceY + image.sourceHeight).toInt()
      )
      canvas.save()
      canvas.clipRect(grid.left, 0f, grid.left + grid.columns * grid.cellWidth, height)
      canvas.drawBitmap(bitmap, source, target, paint)
      canvas.restore()
    }
  }

  /** Where the grid's cells lie, for the images placed at them, rows from line `origin`'s. */
  class Grid(val left: Float, val columns: Int, val cellWidth: Float, val rowHeight: Float, val origin: Double)
}

private fun hardware(bitmap: Bitmap) =
  Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && bitmap.config == Bitmap.Config.HARDWARE

/**
 * `picture`'s pixels as a bitmap, read where they are: premultiplied red, green, blue and alpha,
 * which is how an `ARGB_8888` bitmap holds them. Where it can, the bitmap moves them to the
 * graphics memory it draws from, so the app keeps no second copy of its own. The picture goes at
 * once: the terminal keeps its pixels as long as it needs them.
 */
private fun bitmap(picture: TerminalPicture): Bitmap? = picture.use {
  val width = it.width().toInt()
  val height = it.height().toInt()
  if (width <= 0 || height <= 0) return null
  val bitmap = try {
    Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
  } catch (_: OutOfMemoryError) {
    return null
  }
  bitmap.copyPixelsFromBuffer(Pointer(it.address().toLong()).getByteBuffer(0, width.toLong() * height * 4))
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return bitmap
  val uploaded = bitmap.copy(Bitmap.Config.HARDWARE, false) ?: return bitmap
  bitmap.recycle()
  uploaded
}
