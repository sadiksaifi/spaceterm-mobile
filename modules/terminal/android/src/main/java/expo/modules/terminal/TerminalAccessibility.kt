package expo.modules.terminal

import android.graphics.Rect
import android.graphics.RectF
import android.os.Bundle
import android.view.View
import android.view.accessibility.AccessibilityEvent
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import androidx.customview.widget.ExploreByTouchHelper
import kotlin.math.max
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.TerminalText

/**
 * The lines that show, as TalkBack reads them: one node each, in order, from the text the Machine
 * sends while TalkBack explores by touch. The cursor's line says so, and activating a line raises
 * the keyboard. The terminal scrolls through history a page at a time, as a drag does. Until the
 * text comes, and while TalkBack is off, no line is there.
 */
class TerminalAccessibility(private val canvas: TerminalCanvas, private val scroll: TerminalScroll) :
  ExploreByTouchHelper(canvas) {
  /** The text of lines `first` through `last`, as the terminal has it. */
  var text: ((ULong, ULong) -> TerminalText?)? = null
  var onShowKeyboard: (() -> Unit)? = null
  /** What TalkBack says of the line the cursor is on, after its text. */
  var cursorLabel = ""
  /** What activating a line does, as TalkBack says it. */
  var showKeyboardLabel: CharSequence? = null

  /** Whether TalkBack reads the terminal, so its lines are there. */
  var reading = false
    set(value) {
      if (value == field) return
      field = value
      refresh()
    }

  /** The lines' nodes by their ids, made once for each change of the text or the lines shown. */
  private var nodes: Map<Int, Node>? = null
  /** The lines `nodes` were made for. */
  private var made: ULongRange? = null

  init {
    canvas.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
    ViewCompat.setAccessibilityDelegate(canvas, this)
  }

  /** The text, or where the lines are, changed. */
  fun refresh() {
    nodes = null
    made = null
    invalidateRoot()
  }

  /** The lines moved: they change once other lines show. */
  fun moved() {
    if (reading && canvas.shownLines() != made) refresh()
  }

  private fun nodes(): Map<Int, Node> {
    nodes?.let { return it }
    val shown = if (reading) canvas.shownLines() else null
    val text = shown?.let { text?.invoke(it.first, it.last) }
    val grid = RectF(canvas.inset.left, canvas.inset.top, canvas.width - canvas.inset.right, canvas.height - canvas.inset.bottom)
    val made = LinkedHashMap<Int, Node>()
    for (line in text?.lines.orEmpty()) {
      val cursor = line.line == text?.cursor
      if (line.text.isEmpty() && !cursor) continue
      val top = canvas.lineY(line.line.toDouble())
      val rect = RectF(grid.left, top, grid.right, top + canvas.rowHeight)
      if (!rect.intersect(grid)) continue
      val bounds = Rect()
      rect.roundOut(bounds)
      made[id(line.line)] = Node(line.text, cursor, bounds)
    }
    nodes = made
    this.made = shown
    return made
  }

  override fun getVirtualViewAt(x: Float, y: Float): Int =
    (nodes().entries.firstOrNull { it.value.bounds.contains(x.roundToInt(), y.roundToInt()) }?.key ?: INVALID_ID)

  override fun getVisibleVirtualViews(ids: MutableList<Int>) {
    ids.addAll(nodes().keys)
  }

  @Suppress("DEPRECATION")
  override fun onPopulateNodeForVirtualView(id: Int, node: AccessibilityNodeInfoCompat) {
    val line = nodes()[id]
    // A line that went since TalkBack asked for it reads as nothing, where it was.
    node.contentDescription = line?.text ?: ""
    node.setBoundsInParent(line?.bounds ?: Rect())
    node.className = android.widget.TextView::class.java.name
    if (line == null) return
    if (line.cursor) node.stateDescription = cursorLabel
    node.addAction(AccessibilityActionCompat(AccessibilityNodeInfoCompat.ACTION_CLICK, showKeyboardLabel))
  }

  override fun onPerformActionForVirtualView(id: Int, action: Int, arguments: Bundle?): Boolean {
    if (action != AccessibilityNodeInfoCompat.ACTION_CLICK) return false
    onShowKeyboard?.invoke()
    return true
  }

  override fun onPopulateNodeForHost(node: AccessibilityNodeInfoCompat) {
    val backward = scroll.enabled && scroll.position > 0
    val forward = scroll.enabled && scroll.position + canvas.height < scroll.range
    node.isScrollable = backward || forward
    if (backward) {
      node.addAction(AccessibilityActionCompat.ACTION_SCROLL_BACKWARD)
      node.addAction(AccessibilityActionCompat.ACTION_SCROLL_UP)
    }
    if (forward) {
      node.addAction(AccessibilityActionCompat.ACTION_SCROLL_FORWARD)
      node.addAction(AccessibilityActionCompat.ACTION_SCROLL_DOWN)
    }
  }

  // TalkBack's scroll pages through the lines, as a drag does.
  override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean {
    val direction = when (action) {
      AccessibilityNodeInfoCompat.ACTION_SCROLL_BACKWARD, android.R.id.accessibilityActionScrollUp -> -1
      AccessibilityNodeInfoCompat.ACTION_SCROLL_FORWARD, android.R.id.accessibilityActionScrollDown -> 1
      else -> return super.performAccessibilityAction(host, action, args)
    }
    val shown = canvas.shownLines() ?: return false
    val before = scroll.position
    val page = max(1, (shown.last - shown.first).toInt()) * canvas.rowHeight.toDouble()
    scroll.nudge(direction * page)
    if (scroll.position == before) return false
    refresh()
    canvas.sendAccessibilityEvent(AccessibilityEvent.TYPE_VIEW_SCROLLED)
    return true
  }

  // A scroll tells which lines show of those the terminal has, as a list tells its items.
  override fun onInitializeAccessibilityEvent(host: View, event: AccessibilityEvent) {
    super.onInitializeAccessibilityEvent(host, event)
    if (event.eventType != AccessibilityEvent.TYPE_VIEW_SCROLLED) return
    val place = canvas.screen?.place ?: return
    val shown = canvas.shownLines() ?: return
    val rows = canvas.screen?.rows?.toULong() ?: 0u
    event.isScrollable = true
    event.scrollY = scroll.position
    event.maxScrollY = max(0, scroll.range - canvas.height)
    event.itemCount = (place.screen + rows - place.oldest).toInt()
    event.fromIndex = (shown.first - place.oldest).toInt()
    event.toIndex = minOf(event.itemCount - 1, (shown.last - place.oldest).toInt())
  }

  /** A line's id, the same while it shows, so TalkBack's focus stays on it. */
  private fun id(line: ULong): Int = (line and 0x3fffffffu).toInt()

  private class Node(val text: String, val cursor: Boolean, val bounds: Rect)
}
