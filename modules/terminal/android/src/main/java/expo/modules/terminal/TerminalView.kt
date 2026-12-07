package expo.modules.terminal

import android.animation.ValueAnimator
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.keyrow.KeyInputView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import expo.modules.libspaceterm.sharedMachines
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.ClipboardAccess
import uniffi.spaceterm_mobile.Delivery
import uniffi.spaceterm_mobile.MachinesException
import uniffi.spaceterm_mobile.PaneTerminal
import uniffi.spaceterm_mobile.SessionEnded
import uniffi.spaceterm_mobile.TerminalListener
import uniffi.spaceterm_mobile.TerminalScreen
import uniffi.spaceterm_mobile.TerminalState
import uniffi.spaceterm_mobile.TerminalStyle

/**
 * A Pane's live terminal. It claims the Pane while it is on screen, draws each screen the Machine
 * pushes, and sends what is typed, all natively. The grid fills the room `inset` leaves, or the
 * room above the key row while the keyboard is up, so the Terminal Session takes that size while
 * this device is its Pane's Active Client. A full-screen program fits what shows, as on any other
 * client.
 */
class TerminalView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var machineId = ""
  var workspaceId = ""
  var paneId = ""
  var style: TerminalStyle? = null
    set(value) {
      if (value == null || value == field) return
      field = value
      terminal?.setStyle(value)
    }

  /** In density-independent pixels, as iOS's points. */
  var fontSize = 13f
    set(value) {
      if (value == field) return
      field = value
      canvas.metrics = CellMetrics(CellMetrics.Faces.load(context.assets), value * density)
      placeGrid()
    }

  /** The room the bars leave, with the gaps around the grid, as JavaScript gives it. */
  var inset = TerminalInset()
    set(value) {
      if (value == field) return
      field = value
      placeGrid()
    }

  /** What programs may do with the clipboard, as the person set it. */
  var clipboard = ClipboardAccess(writes = true, reads = false)
    set(value) {
      if (value == field) return
      field = value
      terminal?.setClipboard(value)
    }

  /** Whether a tap raises the keyboard. While false, the keyboard goes down. */
  var active: Boolean
    get() = input.active
    set(value) {
      input.active = value
    }

  /** Where the Pane's Terminal Session is, each time that changes: see `stateEvent`. */
  val onState by EventDispatcher()
  /** Something typed went nowhere, as the terminal was not live or the Machine refused it. */
  val onUnsent by EventDispatcher()

  val input = KeyInputView(context)
  private val canvas = TerminalCanvas(context)
  private var terminal: PaneTerminal? = null
  /** The Pane `terminal` shows, as machine, Workspace and Pane. */
  private var opened = emptyList<String>()
  private val events = TerminalEvents(this)
  /** The state `onState` last told. */
  private var told: TerminalState? = null
  /** Where the key row's keys settle, from the window's top, while the row shows. */
  private var rowTop: Int? = null
  private val density = resources.displayMetrics.density

  init {
    addView(canvas)
    addView(input)
    input.onTyped = typed@{ typed ->
      val terminal = terminal ?: return@typed
      when (terminal.send(typed)) {
        Delivery.Sent -> Unit
        // The state it left, as when the connection refused it, comes first.
        Delivery.Unsent -> refused()
        is Delivery.TooLarge -> Unit
      }
      canvas.restartBlink()
    }
    input.onFocus = { syncBlink() }
    input.onRowTop = { top ->
      rowTop = top
      placeGrid()
    }
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val width = right - left
    val height = bottom - top
    for (child in listOf(canvas, input)) {
      child.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
      child.layout(0, 0, width, height)
    }
    placeGrid()
  }

  /**
   * Lays the grid in the room the bars leave, which ends above the key row and the keyboard while
   * they are up, then fits the terminal to it.
   */
  private fun placeGrid() {
    val origin = IntArray(2).also(::getLocationInWindow)[1]
    val keyboard = rowTop?.let { max(0, origin + height - it) } ?: 0
    // On whole pixels, so the rows and their text lie on the screen's pixels.
    val pixels = { dp: Double -> (dp * density).roundToInt().toFloat() }
    val gap = pixels(inset.vertical)
    val bottom = (pixels(inset.bottom) + gap).coerceAtLeast(if (keyboard > 0) keyboard + gap else 0f)
    canvas.inset = Edges(
      left = pixels(inset.horizontal),
      top = pixels(inset.top + inset.lead),
      right = pixels(inset.horizontal),
      bottom = bottom
    )
    canvas.screen?.let { canvas.scroll(following(it)) }
    connect()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    connect()
    syncBlink()
  }

  override fun onDetachedFromWindow() {
    close()
    super.onDetachedFromWindow()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    syncBlink()
  }

  /**
   * Blinks what the program asks to while the person can see it: with the app in front, and
   * unless animations are off. The cursor blinks only while the terminal takes typing.
   */
  private fun syncBlink() {
    val animations = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled()
    canvas.blinks = isAttachedToWindow && windowVisibility == VISIBLE && animations
    canvas.cursorBlinks = input.hasFocus()
  }

  /**
   * Opens the terminal once the view is on screen with its Pane, theme and room for a grid, or
   * opens it again for another Pane. An open one takes the grid's new size.
   */
  fun connect() {
    if (!isAttachedToWindow || paneId.isEmpty()) return
    val style = style ?: return
    val size = canvas.grid ?: return
    val pane = listOf(machineId, workspaceId, paneId)
    terminal?.let {
      if (opened == pane) return it.resize(size)
    }
    close()
    // The Machine sends screens as often as this display shows them.
    val frames = display?.supportedModes?.maxOfOrNull { it.refreshRate } ?: 60f
    // A Machine this device has not paired, as in a build that fakes its Machines, opens none.
    terminal = try {
      sharedMachines(context.applicationContext).openTerminal(
        machineId, workspaceId, paneId, size, style, frames.roundToInt().toUInt(), events
      )
    } catch (_: MachinesException) {
      null
    }
    opened = pane
    terminal?.setClipboard(clipboard)
    refresh()
  }

  /** Starts a fresh shell in a Pane whose Terminal Session ended, or tries its directory again. */
  fun start() {
    terminal?.start()
  }

  /** Claims the Pane again now while the terminal is connecting. */
  fun retry() {
    terminal?.retry()
  }

  private fun close() {
    terminal?.let {
      it.release()
      it.close()
    }
    terminal = null
    opened = emptyList()
    told = null
    canvas.show(null, 0.0)
  }

  /** Draws the terminal's latest screen, and tells a change of its state. */
  internal fun refresh() {
    val terminal = terminal
    val screen = terminal?.screen()
    canvas.show(screen, screen?.let(::following) ?: 0.0)
    // Animations may have been turned off or on since.
    syncBlink()
    val state = terminal?.state() ?: return
    if (state == told) return
    told = state
    onState(stateEvent(state))
  }

  /** The Machine refused what was sent, or the connection could not take it. */
  internal fun refused() {
    // The state it left comes first.
    refresh()
    onUnsent(emptyMap<String, Any>())
  }

  /**
   * Refuses the paste the Machine holds for the person to confirm. Until the view can ask, a paste
   * that could run commands goes nowhere, as one iOS cannot ask about.
   */
  internal fun refusePaste() {
    val terminal = terminal ?: return
    val request = terminal.pasteRequest() ?: return
    terminal.resolvePaste(request.id, false)
  }

  /**
   * The line at the top that keeps the cursor's row in view while the view follows the screen.
   * Without a cursor, the screen's rows shown stay, as a program that hides it may still draw near
   * the top. A screen shorter than the view, as one about to grow to fit it, has the history
   * above it shown when its cursor is on its last row: the terminal grows such a screen by pulling
   * that history down, so the lines stay where they are when the grown screen comes.
   */
  private fun following(screen: TerminalScreen): Double {
    val place = screen.place
    if (place.top < place.screen) return place.top.toDouble()
    val rows = screen.rows.toInt()
    val fits = canvas.fits
    val cursor = screen.cursor
    if (rows <= fits) {
      if (cursor == null || cursor.line - place.screen != (rows - 1).toULong()) return place.screen.toDouble()
      val history = min(place.screen - place.oldest, Int.MAX_VALUE.toULong()).toInt()
      return place.screen.toDouble() - min(fits - rows, history)
    }
    val shown = max(0.0, floor(canvas.top - place.screen.toDouble())).toInt()
    val row = cursor?.let { (it.line - place.screen).toInt() + 1 - fits } ?: shown
    return place.screen.toDouble() + min(max(0, row), rows - fits)
  }
}

/** `state` as JavaScript reads it. */
private fun stateEvent(state: TerminalState): Map<String, Any> = when (state) {
  TerminalState.Connecting -> mapOf("state" to "connecting")
  TerminalState.Live -> mapOf("state" to "live")
  // Absent where the Machine gave no cause.
  is TerminalState.Ended -> when (val cause = state.cause) {
    is SessionEnded.Exited -> mapOf("state" to "ended", "cause" to mapOf("kind" to "exited", "code" to cause.code.toLong()))
    SessionEnded.Signaled -> mapOf("state" to "ended", "cause" to mapOf("kind" to "signaled"))
    SessionEnded.EndAllSessions -> mapOf("state" to "ended", "cause" to mapOf("kind" to "end-all-sessions"))
    null -> mapOf("state" to "ended")
  }
  TerminalState.DirectoryUnavailable -> mapOf("state" to "directory-unavailable")
  TerminalState.Starting -> mapOf("state" to "starting")
  TerminalState.Closed -> mapOf("state" to "closed")
}

/**
 * Hears from the terminal's thread and draws on the main thread, once for any number of changes
 * that come before it gets there.
 */
private class TerminalEvents(view: TerminalView) : TerminalListener {
  private val view = WeakReference(view)
  private val main = Handler(Looper.getMainLooper())
  private val pending = AtomicBoolean(false)

  override fun screenChanged() = schedule()

  override fun stateChanged() = schedule()

  override fun pasteRequested() {
    main.post { view.get()?.refusePaste() }
  }

  override fun copied(text: String, html: String?) = Unit

  override fun clipboardRead(id: ULong) = Unit

  override fun bell() = Unit

  override fun textChanged(announcement: String?) = Unit

  override fun unsent() {
    main.post { view.get()?.refused() }
  }

  private fun schedule() {
    if (pending.getAndSet(true)) return
    main.post {
      pending.set(false)
      view.get()?.refresh()
    }
  }
}
