package expo.modules.terminal

import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.Drawable
import android.os.Build
import android.view.ActionMode
import android.view.Choreographer
import android.view.HapticFeedbackConstants
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewConfiguration
import android.widget.Magnifier
import androidx.compose.ui.graphics.toArgb
import expo.modules.keyrow.appColorScheme
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.TerminalLink
import uniffi.spaceterm_mobile.TerminalScreen
import uniffi.spaceterm_mobile.TerminalSelection

/**
 * Selects the terminal's text as Android selects text, with Desktop's words and lines. A touch and
 * hold selects the word under it and a drag from there extends the Selection; a double tap selects
 * a word and a triple tap the logical line, wrapped rows included. The Selection's handles drag
 * its ends, with the system's magnifier over the finger, and a drag near the top or bottom scrolls
 * on. The floating toolbar offers Copy and Paste once the finger lifts. A tap away clears the
 * Selection. As on iOS, a touch and hold on no word, or a tap on the cursor while the keyboard is
 * up, offers Paste. While the program takes taps as clicks, only a touch and hold selects, as Shift
 * does on Desktop while a program tracks the mouse.
 *
 * It draws over `canvas`'s lines, in their coordinates, with a link a finger is on shown pressed,
 * and keeps the Selection on its lines as
 * they move, until they are numbered anew or the terminal no longer keeps it, as once `clear`
 * erases its text.
 */
class TextSelection(private val canvas: TerminalCanvas) {
  /** The word, or with 3 clicks the line, at a cell, by Desktop's rules. */
  var select: ((ULong, UShort, UByte) -> TerminalSelection?)? = null
  /**
   * The Selection as it stands on the latest screen, by the terminal's rules: `null` once its text
   * or its lines went.
   */
  var keep: ((TerminalSelection) -> TerminalSelection?)? = null
  /** The person starts moving an end of the Selection. */
  var onChange: (() -> Unit)? = null
  var onCopy: ((TerminalSelection) -> Unit)? = null
  var onPaste: (() -> Unit)? = null
  /** Scrolls the lines by pixels, positive toward newer lines. */
  var onAutoscroll: ((Double) -> Unit)? = null
  /** Whether the clipboard has text to paste. */
  var pasteable: () -> Boolean = { false }
  /** Whether the keyboard is up, so the cursor is where typing and a paste go. */
  var typing: () -> Boolean = { false }
  /**
   * Whether taps go to the program as clicks: a double or triple tap selects nothing then, and a
   * tap on the cursor offers no Paste.
   */
  var programTaps = false

  /** The link a finger is on, shown pressed over its cells, or `null`. */
  var pressed: TerminalLink? = null
    set(value) {
      if (value == field) return
      field = value
      canvas.invalidate()
    }

  /** Whether there is a Selection. */
  val active: Boolean
    get() = selection != null

  /** Whether a tap now goes to the Selection or the toolbar, not to the keyboard or the program. */
  val takesTap: Boolean
    get() = active || toolbar != null

  /** Told each time `takesTap` may have changed, as Back then clears the Selection first. */
  var onTakesTap: (() -> Unit)? = null

  private val density = canvas.resources.displayMetrics.density
  /** The epoch the Selection's lines count in. */
  private var epoch: ULong? = null
  private var columns = 1
  /** The lines a Selection can cover: the oldest the view can show through the screen's last. */
  private var lines = 0L..0L
  /** The lines drawn now. A Selection shows only over them, however many lines it covers. */
  private var drawn = 0L..0L
  /** The cursor's cell, where a tap offers Paste while the keyboard is up. */
  private var cursor: Spot? = null

  private var selection: Span? = null
    set(value) {
      if (value == field) return
      field = value
      canvas.invalidate()
      onTakesTap?.invoke()
    }

  /** The Selection a hold started from, which its drag extends, and the end a handle drag moves. */
  private var anchor: Span? = null
  private var dragging: End? = null
  /** Where the finger is from the end it drags, so the end does not jump to the finger. */
  private var gripX = 0f
  private var gripY = 0f
  /** Where the finger is, for the autoscroll, and the boundary the drag last moved an end to. */
  private var lastX = 0f
  private var lastY = 0f
  private var lastAt: Spot? = null
  /**
   * Where the finger of a hold or a handle's drag landed, until it moves past the touch slop. The
   * lines may move under a finger that stays, as when the keyboard's room changes, and the
   * Selection stays what the finger landed on until the finger itself moves.
   */
  private var landedX: Float? = null
  private var landedY = 0f
  private val slop = ViewConfiguration.get(canvas.context).scaledTouchSlop
  /** A touch and hold on no word, which offers Paste where it lifts. */
  private var holdingBlank = false
  private var magnifier: Magnifier? = null
  private var autoscrolling = false
  private var lastFrame = 0L
  private val autoscroll = Choreographer.FrameCallback { autoscrolled(it) }

  private var toolbar: ActionMode? = null
    set(value) {
      field = value
      onTakesTap?.invoke()
    }
  /** Where the toolbar points when it offers only Paste. */
  private var pasteTarget: RectF? = null
  /** The toolbar was put away while the lines move, and comes back once they stop. */
  private var toolbarSuspended = false

  private val highlight = Paint().apply { style = Paint.Style.FILL }
  /** A pressed link's highlight, in Material's on-surface color. */
  private val pressedPaint = Paint().apply {
    style = Paint.Style.FILL
    isAntiAlias = true
  }
  private var startHandle: Drawable? = null
  private var endHandle: Drawable? = null
  /** The night mode the colors and handles were made for. */
  private var themedFor: Int? = null

  private enum class End { START, END }

  /**
   * Takes the screen's lines. A Selection of lines numbered anew goes, as does one the terminal no
   * longer keeps.
   */
  fun show(screen: TerminalScreen?) {
    if (screen == null) {
      epoch = null
      return clear()
    }
    if (epoch != screen.place.epoch) {
      epoch = screen.place.epoch
      clear()
    }
    columns = max(1, screen.columns.toInt())
    val last = (screen.place.screen + screen.rows.toULong()).toLong() - 1
    lines = min(screen.place.oldest.toLong(), last)..last
    drawn = screen.first.toLong()..(screen.first.toLong() + max(1, screen.lines.size) - 1)
    cursor = screen.cursor?.let { Spot(it.line.toLong(), it.column.toInt()) }
    keepSelection()
    canvas.invalidate()
    follow()
  }

  /** Keeps the Selection as the terminal keeps it, which may start it further on or end it. */
  private fun keepSelection() {
    val range = selection ?: return
    val keep = keep ?: return
    val asked = copied ?: return
    val kept = keep(asked) ?: return clear()
    if (kept != asked) selection = Span(Spot(kept.startLine.toLong(), kept.startColumn.toInt()), range.to)
  }

  /** Clears the Selection. */
  fun clear() {
    dismissToolbar()
    selection = null
    anchor = null
    dragging = null
    holdingBlank = false
    stopDrag()
  }

  /** The Selection as the terminal copies it: its cells, both ends included. */
  val copied: TerminalSelection?
    get() {
      val range = selection ?: return null
      val epoch = epoch ?: return null
      if (range.from == range.to || (range.to.line <= 0 && range.to.column <= 0)) return null
      val end = if (range.to.column > 0) Spot(range.to.line, range.to.column - 1) else Spot(range.to.line - 1, columns - 1)
      // A range that covers no whole cell, as one from a line's end to the next line's start,
      // copies nothing.
      if (range.from.column !in 0 until columns || end.column !in 0 until columns || range.from > end) return null
      return TerminalSelection(
        epoch, range.from.line.toULong(), range.from.column.toUShort(), end.line.toULong(), end.column.toUShort()
      )
    }

  // Geometry, in the canvas's pixels

  private val cellWidth get() = canvas.metrics.width
  private val rowHeight get() = canvas.rowHeight

  private fun x(column: Int): Float = canvas.inset.left + column * cellWidth

  /** Where line `line`'s row starts, on the pixel the canvas draws it from. */
  private fun y(line: Long): Float = canvas.lineY(line.toDouble())

  /** The line at `y`, kept within the lines. */
  private fun lineAt(y: Float): Long = canvas.lineAt(y).coerceIn(lines.first, lines.last)

  /** The cell under `x`, `y`, kept within the lines. */
  fun cellAt(x: Float, y: Float): Spot {
    val column = floor((x - canvas.inset.left) / cellWidth).toInt()
    return Spot(lineAt(y), column.coerceIn(0, columns - 1))
  }

  /** The cell under `x`, `y`, or `null` off the grid's columns or the lines. */
  fun cellIn(x: Float, y: Float): Spot? {
    val column = floor((x - canvas.inset.left) / cellWidth).toInt()
    val line = canvas.lineAt(y)
    return if (column in 0 until columns && line in lines) Spot(line, column) else null
  }

  /** The boundary between cells nearest `x`, `y`. */
  private fun boundaryAt(x: Float, y: Float): Spot {
    val column = ((x - canvas.inset.left) / cellWidth).roundToInt()
    return Spot(lineAt(y), column.coerceIn(0, columns))
  }

  /**
   * The boundary one cell before `spot`, or with `forward` one cell after it, across the end of a
   * line. `null` past the lines a Selection can cover.
   */
  private fun beside(spot: Spot, forward: Boolean): Spot? {
    if (forward) {
      if (spot.column < columns) return Spot(spot.line, spot.column + 1)
      if (spot.line >= lines.last) return null
      return Spot(spot.line + 1, 1)
    }
    if (spot.column > 0) return Spot(spot.line, spot.column - 1)
    if (spot.line <= lines.first) return null
    return Spot(spot.line - 1, columns - 1)
  }

  private fun cellRect(spot: Spot): RectF {
    val top = y(spot.line)
    return RectF(x(spot.column), top, x(spot.column) + cellWidth, y(spot.line + 1).coerceAtLeast(top + 1))
  }

  /** The rows `range` covers among those drawn, each out to the right edge but its last. */
  private fun rows(range: Span): List<RectF> {
    val first = max(range.from.line, drawn.first)
    val last = min(range.to.line, drawn.last)
    if (first > last) return emptyList()
    return (first..last).mapNotNull { line ->
      val start = if (line == range.from.line) range.from.column else 0
      val end = if (line == range.to.line) range.to.column else columns
      if (end <= start && range.from.line != range.to.line) return@mapNotNull null
      RectF(x(start).roundToInt().toFloat(), y(line), x(end).roundToInt().toFloat(), y(line + 1))
    }
  }

  /** Where the lines show between the bars, where a drag scrolls near the edges. */
  private val visibleTop get() = canvas.inset.top
  private val visibleBottom get() = canvas.height - canvas.inset.bottom

  // Taps

  /**
   * Selects the word, or with 3 `clicks` the line, at `cell` and offers the toolbar, or clears the
   * Selection on a blank. `cell` is where the first of the taps landed: the lines may have slid
   * since, as when that tap raised the keyboard.
   */
  fun tapped(cell: Spot, clicks: Int) {
    if (selectAt(cell, clicks)) showToolbar() else clear()
  }

  /** A single tap: clears the Selection, or puts the toolbar away. */
  fun tappedOnce() {
    if (active) return clear()
    dismissToolbar()
  }

  /** Whether `x`, `y` is on the cursor, as wide as a finger, as Android is with its insertion handle. */
  fun onCursor(x: Float, y: Float): Boolean {
    val cell = cursor?.let(::cellRect) ?: return false
    val reach = 48 * density
    val dx = max(0f, reach - cell.width()) / 2
    val dy = max(0f, reach - cell.height()) / 2
    return x in cell.left - dx..cell.right + dx && y in cell.top - dy..cell.bottom + dy
  }

  /** Offers Paste at the cursor, as a tap on it does while the keyboard is up. */
  fun offerPasteAtCursor() {
    cursor?.let { offerPaste(cellRect(it)) }
  }

  /** Selects the word or line at `cell`. Whether there was one. */
  private fun selectAt(cell: Spot, clicks: Int): Boolean {
    val found = select?.invoke(cell.line.toULong(), cell.column.toUShort(), clicks.toUByte()) ?: return false
    epoch = found.epoch
    selection = Span(
      Spot(found.startLine.toLong(), found.startColumn.toInt()),
      Spot(found.endLine.toLong(), found.endColumn.toInt() + 1)
    )
    return true
  }

  // Touch and hold

  /** A touch and hold at `x`, `y` selects the word there, which a drag then extends. */
  fun hold(x: Float, y: Float) {
    dismissToolbar()
    holdingBlank = false
    val cell = cellAt(x, y)
    if (!selectAt(cell, 2)) {
      clear()
      holdingBlank = true
      return
    }
    canvas.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    anchor = selection
    dragging = null
    gripX = 0f
    gripY = 0f
    lastAt = null
    land(x, y)
    magnify(x, cell)
    startAutoscroll(x, y)
  }

  /** Extends the Selection the hold started from to `x`, `y`. */
  private fun extend(x: Float, y: Float) {
    val anchor = anchor ?: return
    val at = boundaryAt(x, y)
    selection = if (at < anchor.from) Span(at, anchor.to) else Span(anchor.from, maxOf(at, anchor.to))
    moved(at)
    magnify(x, at)
  }

  // Handles

  /**
   * Starts dragging the end of the Selection whose handle is under `x`, `y`. Whether one was, so
   * the drag is the handle's and not the lines'.
   */
  fun grab(x: Float, y: Float): Boolean {
    val range = selection ?: return false
    val reach = HANDLE_REACH * density
    val near = listOf(End.START to range.from, End.END to range.to)
      .mapNotNull { (end, spot) -> handleBounds(end, spot)?.let { Triple(end, spot, it) } }
      .filter { (_, _, bounds) ->
        val dx = max(0f, (reach - bounds.width()) / 2)
        val dy = max(0f, (reach - bounds.height()) / 2)
        x in bounds.left - dx..bounds.right + dx && y in bounds.top - dy..bounds.bottom + dy
      }
      .minByOrNull { (_, _, bounds) -> hypot(x - bounds.centerX(), y - bounds.centerY()) }
      ?: return false
    val (end, spot, _) = near
    dragging = end
    // From the boundary's middle, which a move keeps under the finger as it was.
    gripX = x - x(spot.column)
    gripY = y - (y(spot.line) + rowHeight / 2)
    dismissToolbar()
    onChange?.invoke()
    lastAt = spot
    land(x, y)
    magnify(x - gripX, spot)
    startAutoscroll(x, y)
    return true
  }

  /** Moves the dragged end to `x`, `y`, less the grip; past the other end, they trade places. */
  private fun moveHandle(x: Float, y: Float) {
    val range = selection ?: return
    val dragging = dragging ?: return
    val px = x - gripX
    val py = y - gripY
    var at = boundaryAt(px, py)
    val fixed = if (dragging == End.START) range.to else range.from
    if (at == fixed) {
      // An end never meets the other: the Selection keeps a cell, on the other side where the
      // lines end on this one.
      val forward = dragging == End.END
      at = beside(at, forward) ?: beside(at, !forward) ?: return
    }
    if (at < fixed) {
      selection = Span(at, fixed)
      this.dragging = End.START
    } else {
      selection = Span(fixed, at)
      this.dragging = End.END
    }
    moved(at)
    magnify(px, at)
  }

  /** Notes where the finger landed, which it has yet to move from. */
  private fun land(x: Float, y: Float) {
    landedX = x
    landedY = y
  }

  /** Follows the finger of a hold or a handle's drag to `x`, `y`. */
  fun drag(x: Float, y: Float) {
    lastX = x
    lastY = y
    val still = landedX?.let { max(abs(x - it), abs(y - landedY)) <= slop } ?: false
    if (!still) landedX = null
    when {
      holdingBlank -> Unit
      dragging != null -> moveHandle(x, y)
      anchor != null && !still -> extend(x, y)
    }
  }

  /** The finger of a hold or a handle's drag lifted at `x`, `y`, or the system took it. */
  fun release(x: Float, y: Float, cancelled: Boolean) {
    if (holdingBlank) {
      holdingBlank = false
      if (!cancelled) offerPaste(cellRect(cellAt(x, y)))
      return
    }
    stopDrag()
    if (active) showToolbar()
  }

  private fun stopDrag() {
    magnifier?.dismiss()
    anchor = null
    dragging = null
    lastAt = null
    landedX = null
    stopAutoscroll()
  }

  /** A tick each time a dragged end reaches another boundary, as a text handle's does. */
  private fun moved(at: Spot) {
    if (at == lastAt) return
    val first = lastAt == null
    lastAt = at
    if (!first && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      canvas.performHapticFeedback(HapticFeedbackConstants.TEXT_HANDLE_MOVE)
    }
  }

  /** Shows the magnifier over line `at.line` at `x`, kept on the grid, as over a text handle. */
  private fun magnify(x: Float, at: Spot) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
    val magnifier = magnifier ?: (
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) Magnifier.Builder(canvas).build() else Magnifier(canvas)
    ).also { magnifier = it }
    val left = canvas.inset.left
    val center = x.coerceIn(left, left + columns * cellWidth)
    magnifier.show(center, y(at.line) + rowHeight / 2)
  }

  // Autoscroll

  /** Scrolls on while the finger is near the top or bottom of the lines. */
  private fun startAutoscroll(x: Float, y: Float) {
    lastX = x
    lastY = y
    if (autoscrolling) return
    autoscrolling = true
    lastFrame = 0L
    Choreographer.getInstance().postFrameCallback(autoscroll)
  }

  private fun stopAutoscroll() {
    if (!autoscrolling) return
    autoscrolling = false
    Choreographer.getInstance().removeFrameCallback(autoscroll)
  }

  private fun autoscrolled(frame: Long) {
    if (!autoscrolling) return
    Choreographer.getInstance().postFrameCallback(autoscroll)
    val seconds = if (lastFrame == 0L) 0.0 else (frame - lastFrame) / 1e9
    lastFrame = frame
    val top = visibleTop
    val bottom = visibleBottom
    val edge = max(rowHeight * 2, 44 * density)
    val into = when {
      lastY < top + edge -> -(top + edge - lastY)
      lastY > bottom - edge -> lastY - (bottom - edge)
      else -> 0f
    }
    // Not for a finger that has yet to move, which may have landed near an edge.
    if (into == 0f || seconds <= 0 || landedX != null) return
    // Faster the further in, up to a screen's height a second.
    val speed = (bottom - top) * min(1f, abs(into) / edge) * (if (into < 0) -1 else 1)
    onAutoscroll?.invoke(speed * seconds)
    if (dragging != null) moveHandle(lastX, lastY) else extend(lastX, lastY)
  }

  // The toolbar

  /** Puts the toolbar away while the person moves the lines. */
  fun suspendToolbar() {
    if (toolbar == null || pasteTarget != null) return dismissToolbar()
    dismissToolbar()
    toolbarSuspended = true
  }

  /** Offers the toolbar again once the lines stop, as after text scrolls, if the Selection shows. */
  fun rest() {
    if (!toolbarSuspended) return
    toolbarSuspended = false
    if (anchor == null && dragging == null && contentRect() != null) showToolbar()
  }

  /** Keeps the toolbar by the Selection as the lines move under it. */
  fun follow() {
    val toolbar = toolbar ?: return
    if (pasteTarget != null) return
    if (contentRect() == null) {
      // Back once the Selection shows again and the lines stop.
      dismissToolbar()
      toolbarSuspended = true
      return
    }
    toolbar.invalidateContentRect()
  }

  private fun showToolbar() {
    pasteTarget = null
    present()
  }

  /** Offers Paste over `cell`, when there is text to paste. */
  private fun offerPaste(cell: RectF) {
    if (!pasteable()) return
    dismissToolbar()
    pasteTarget = cell
    present()
  }

  private fun present() {
    toolbarSuspended = false
    val shown = toolbar
    if (shown != null) {
      shown.invalidate()
      shown.invalidateContentRect()
      return
    }
    toolbar = canvas.startActionMode(Toolbar(), ActionMode.TYPE_FLOATING)
  }

  private fun dismissToolbar() {
    toolbarSuspended = false
    val shown = toolbar ?: return
    toolbar = null
    pasteTarget = null
    shown.finish()
  }

  /** Where the toolbar points: the Selection's rows that show, and the handles under them. */
  private fun contentRect(): RectF? {
    pasteTarget?.let { return it }
    val range = selection ?: return null
    val rows = rows(range)
    if (rows.isEmpty()) return null
    val bounds = RectF(rows.first())
    for (row in rows) bounds.union(row)
    bounds.bottom += handles().second?.intrinsicHeight ?: 0
    val shown = RectF(0f, canvas.clip, canvas.width.toFloat(), visibleBottom)
    return if (shown.intersect(bounds)) shown else null
  }

  private inner class Toolbar : ActionMode.Callback2() {
    override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean = fill(menu)

    override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
      fill(menu)
      return true
    }

    /** Copy and Paste in the system's words. */
    private fun fill(menu: Menu): Boolean {
      menu.clear()
      val pasteOnly = pasteTarget != null
      if (!pasteOnly && copied != null) {
        menu.add(Menu.NONE, android.R.id.copy, 0, android.R.string.copy).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
      }
      if (pasteable()) {
        menu.add(Menu.NONE, android.R.id.paste, 1, android.R.string.paste).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
      }
      return menu.size() > 0
    }

    override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
      when (item.itemId) {
        // The Selection goes once copied, as selected text's does on Android.
        android.R.id.copy -> copied?.let { selected ->
          clear()
          onCopy?.invoke(selected)
        }
        android.R.id.paste -> {
          clear()
          onPaste?.invoke()
        }
        else -> return false
      }
      return true
    }

    override fun onDestroyActionMode(mode: ActionMode) {
      if (toolbar !== mode) return
      toolbar = null
      pasteTarget = null
    }

    override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
      val rect = contentRect() ?: return outRect.set(0, 0, 0, 0)
      outRect.set(rect.left.toInt(), rect.top.toInt(), rect.right.roundToInt(), rect.bottom.roundToInt())
    }
  }

  // Drawing

  /**
   * Draws the pressed link and the Selection over the lines, below the top app bar's edge, with the
   * Selection's handles.
   */
  fun draw(target: Canvas) {
    val pressed = pressed
    val range = selection
    if (pressed == null && range == null) return
    val (start, end) = handles()
    target.save()
    target.clipRect(0f, canvas.clip, canvas.width.toFloat(), canvas.height.toFloat())
    if (pressed != null) {
      val link = Span(
        Spot(pressed.startLine.toLong(), pressed.startColumn.toInt()),
        Spot(pressed.endLine.toLong(), pressed.endColumn.toInt() + 1)
      )
      val outset = PRESSED_OUTSET * density
      val corner = PRESSED_CORNER * density
      for (row in rows(link)) {
        row.inset(-outset, 0f)
        target.drawRoundRect(row, corner, corner, pressedPaint)
      }
    }
    if (range == null) return target.restore()
    for (row in rows(range)) target.drawRect(row, highlight)
    for ((handle, bounds) in listOf(start to handleBounds(End.START, range.from), end to handleBounds(End.END, range.to))) {
      if (handle == null || bounds == null) continue
      handle.setBounds(bounds.left.roundToInt(), bounds.top.roundToInt(), bounds.right.roundToInt(), bounds.bottom.roundToInt())
      handle.draw(target)
    }
    target.restore()
  }

  /**
   * Where the handle of `end`, at `spot`, lies: under the row, its point on the boundary, as the
   * system's handles hang from selected text. `null` while the row is not drawn.
   */
  private fun handleBounds(end: End, spot: Spot): RectF? {
    if (spot.line !in drawn) return null
    val (start, finish) = handles()
    val handle = (if (end == End.START) start else finish) ?: return null
    val width = handle.intrinsicWidth.toFloat()
    val height = handle.intrinsicHeight.toFloat()
    // The point of the start's handle is at its top right, and of the end's at its top left.
    val hotspot = if (end == End.START) width * 3 / 4 else width / 4
    val left = x(spot.column) - hotspot
    val top = y(spot.line + 1)
    return RectF(left, top, left + width, top + height)
  }

  /** The system's handles and the highlight, in Material's primary color, for the night mode. */
  private fun handles(): Pair<Drawable?, Drawable?> {
    val mode = canvas.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    if (mode != themedFor) {
      themedFor = mode
      val primary = appColorScheme(canvas.context, mode == Configuration.UI_MODE_NIGHT_YES).primary.toArgb()
      highlight.color = (primary and 0xffffff) or (SELECTION_ALPHA shl 24)
      val onSurface = appColorScheme(canvas.context, mode == Configuration.UI_MODE_NIGHT_YES).onSurface.toArgb()
      pressedPaint.color = (onSurface and 0xffffff) or (PRESSED_ALPHA shl 24)
      val attributes = canvas.context.obtainStyledAttributes(
        intArrayOf(android.R.attr.textSelectHandleLeft, android.R.attr.textSelectHandleRight)
      )
      startHandle = attributes.getDrawable(0)?.mutate()?.apply { setTint(primary) }
      endHandle = attributes.getDrawable(1)?.mutate()?.apply { setTint(primary) }
      attributes.recycle()
    }
    return startHandle to endHandle
  }

  private companion object {
    /** The Selection's highlight: Material's primary color at 40%. */
    const val SELECTION_ALPHA = 0x66
    /** A pressed link's highlight: Material's on-surface color at 25%. */
    const val PRESSED_ALPHA = 0x40
    /** How far a pressed link's highlight reaches past its cells, and how round its corners are, in dp. */
    const val PRESSED_OUTSET = 1f
    const val PRESSED_CORNER = 3f
    /** How far a handle takes touches, at least, in density-independent pixels. */
    const val HANDLE_REACH = 48f
  }
}

/** A cell boundary: before the cell at `column` of line `line`. */
data class Spot(val line: Long, val column: Int) : Comparable<Spot> {
  override fun compareTo(other: Spot): Int = compareValuesBy(this, other, Spot::line, Spot::column)
}

/** The cells from `from` up to `to`. */
private data class Span(val from: Spot, val to: Spot)
