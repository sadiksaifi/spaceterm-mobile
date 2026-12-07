package expo.modules.terminal

import android.graphics.Canvas
import android.graphics.RenderNode
import android.os.Build
import androidx.annotation.RequiresApi
import kotlin.math.ceil

/**
 * Each line's drawing, recorded once it shows the same twice and drawn again from the recording
 * until what it shows changes, as iOS keeps a layer for each line. A scroll then moves recordings,
 * and output redraws only the lines it touches. A line that changes every time, as a full-screen
 * program redraws its lines, draws directly instead: recording it each time would cost more than
 * it saves. Only the lines a frame draws keep theirs, so a recording of what a line no longer
 * shows, with the images it draws, never outlasts the next frame. Recordings need Android 10 and a
 * hardware canvas; elsewhere each line draws anew.
 */
internal class LineRecordings {
  private val recordings = HashMap<ULong, Recording>()

  /**
   * Draws line `number` from the canvas's origin, `width` by `height`, with `draw` unless `key`,
   * all that the line draws from, is its recording's.
   */
  fun draw(canvas: Canvas, number: ULong, key: Any, width: Int, height: Float, draw: (Canvas) -> Unit) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || !canvas.isHardwareAccelerated) return draw(canvas)
    recordings.getOrPut(number) { Recording() }.draw(canvas, key, width, height, draw)
  }

  /** Lets go of the recordings of lines outside `lines`, all of them for `null`. */
  fun keep(lines: ULongRange?) {
    val iterator = recordings.entries.iterator()
    while (iterator.hasNext()) {
      val (number, recording) = iterator.next()
      if (lines != null && number in lines) continue
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) recording.discard()
      iterator.remove()
    }
  }

  /** Draws every line anew, as when how lines draw changed. */
  fun redraw() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    for (recording in recordings.values) recording.discard()
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private class Recording {
    private val node = RenderNode("TerminalLine")
    /** What the recording shows. */
    private var key: Any? = null
    /** What the line showed when it last drew. */
    private var drawn: Any? = null

    fun draw(canvas: Canvas, key: Any, width: Int, height: Float, draw: (Canvas) -> Unit) {
      if (key == this.key && node.hasDisplayList()) return canvas.drawRenderNode(node)
      // A recording of what the line no longer shows goes, with the images it draws, which the
      // system frees once no frame draws them, rather than wait for the line to settle again.
      if (this.key != null) {
        node.discardDisplayList()
        this.key = null
      }
      val settled = key == drawn
      drawn = key
      if (!settled) return draw(canvas)
      val rows = ceil(height).toInt()
      // Cut at the line's own row, as each line draws within it.
      node.setPosition(0, 0, width, rows)
      val recording = node.beginRecording(width, rows)
      try {
        draw(recording)
      } finally {
        node.endRecording()
      }
      this.key = key
      canvas.drawRenderNode(node)
    }

    fun discard() {
      node.discardDisplayList()
      key = null
      drawn = null
    }
  }
}
