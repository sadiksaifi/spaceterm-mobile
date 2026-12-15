package expo.modules.terminal

import android.animation.ValueAnimator
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.RectF
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Parcel
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityManager
import android.view.inputmethod.InputMethodManager
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.findViewTreeLifecycleOwner
import expo.modules.keyrow.AttachText
import expo.modules.keyrow.KeyInputView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import expo.modules.libspaceterm.sharedMachines
import java.lang.ref.WeakReference
import java.text.DecimalFormat
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt
import uniffi.spaceterm_mobile.ClipboardAccess
import uniffi.spaceterm_mobile.Delivery
import uniffi.spaceterm_mobile.FindStep
import uniffi.spaceterm_mobile.MachinesException
import uniffi.spaceterm_mobile.PaneTerminal
import uniffi.spaceterm_mobile.SessionEnded
import uniffi.spaceterm_mobile.Swipes
import uniffi.spaceterm_mobile.TerminalFind
import uniffi.spaceterm_mobile.TerminalListener
import uniffi.spaceterm_mobile.TerminalScreen
import uniffi.spaceterm_mobile.TerminalState
import uniffi.spaceterm_mobile.TerminalStyle
import uniffi.spaceterm_mobile.UploadStatus

/**
 * A Pane's live terminal. It claims the Pane while it is on screen, draws each screen the Machine
 * pushes, and sends what is typed, all natively. The grid fills the room `inset` leaves, or the
 * room above the key row while the keyboard is up, so the Terminal Session takes that size while
 * this device is its Pane's Active Client. A full-screen program fits what shows, as on any other
 * client. The lines slide with the keyboard as it comes and goes. A vertical swipe scrolls through
 * history as any Android list does, or goes to the program that asked for the wheel. A program that
 * tracks the mouse takes taps and other drags too, while a touch and hold still selects text.
 *
 * Copy and Paste work as in Android text, and a paste that could run commands asks first. Programs
 * reach the clipboard and ring the bell as the person allows, and hear focus leave while the app is
 * in the background or Terminal Find's query takes the typing. Find's field is the top app bar's,
 * in JavaScript; the view finds what it asks for, shows the matches, and tells what it found.
 * Back clears a Selection, then closes Find, before it leaves the screen, through `back`. TalkBack
 * reads the lines that show, pages through history and reads new output aloud, as VoiceOver does.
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
      canvas.foreground = value.foreground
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
      placeUpload()
    }

  /**
   * Whether a program has the whole screen, on the alternate screen. Its grid then runs from the
   * top app bar to `FULL_SCREEN_GAP` above the bar or the key row, with no gap of ours above or
   * below it: the program draws its own edges.
   */
  private var fullScreen = false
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

  var pasteText: PasteText? = null
  var pasteTooLargeText: PasteTooLargeText? = null
  var copyTooLargeText: CopyTooLargeText? = null
  var copyFailedText: CopyFailedText? = null

  var uploadText = UploadText()
    set(value) {
      field = value
      upload.text = value
      input.attachText = AttachText(value.attach, value.chooseFiles, value.photoLibrary)
    }

  /** What TalkBack calls the terminal, whose lines it reads. */
  var terminalLabel: CharSequence?
    get() = canvas.contentDescription
    set(value) {
      canvas.contentDescription = value
    }

  /** What TalkBack says for raising the keyboard. */
  var keyboardLabel: CharSequence?
    get() = input.contentDescription
    set(value) {
      input.contentDescription = value
      accessibility.showKeyboardLabel = value
    }

  /** What TalkBack says of the line the cursor is on, after its text. */
  var cursorLabel: String
    get() = accessibility.cursorLabel
    set(value) {
      accessibility.cursorLabel = value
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
  /**
   * Whether the clipboard has text to paste, from the first time the view shows, each time that
   * changes.
   */
  val onPasteboard by EventDispatcher()
  /** A tap on a web link, with its address. */
  val onOpenLink by EventDispatcher()
  /** Whether Terminal Find is open, and what it found, each time that changes: see `findEvent`. */
  val onFind by EventDispatcher()
  /** Whether the Pane's upload shows, each time that changes, so a cover over the view can offer its Cancel. */
  val onUpload by EventDispatcher()
  /** What `onUpload` last told. */
  private var toldUpload = false
  /**
   * Whether Back now takes a Selection or Find away, by `back`, rather than leave the screen, each
   * time that changes. React Native hears Back before the activity's dispatcher would tell a view.
   */
  val onTakesBack by EventDispatcher()

  val input = KeyInputView(context)
  /** The upload of attached files, under the top app bar. */
  private val upload = UploadPill(context)
  private val canvas = TerminalCanvas(context)
  private val scroll = TerminalScroll(canvas)
  private val swipe = TerminalSwipe(canvas)
  private val selection = TextSelection(canvas)
  private val touch = TerminalTouch(context, this, scroll, swipe, selection)
  private val accessibility = TerminalAccessibility(canvas, scroll)
  /**
   * Where TalkBack hears new output, politely, as a hidden live region: TalkBack reads what it
   * says once it changes. Output that comes while TalkBack still reads earlier output takes the
   * place of any it has yet to start, as TalkBack keeps only the latest change waiting.
   */
  private val announcer = View(context).apply {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
    ViewCompat.setAccessibilityLiveRegion(this, ViewCompat.ACCESSIBILITY_LIVE_REGION_POLITE)
  }
  /** New output that waits to be read aloud with whatever more comes soon after. */
  private var announcing: String? = null
  /** Counts the times waiting output was dropped, so a wait that began before reads nothing. */
  private var announcingDropped = 0L
  private val accessibilityManager = context.getSystemService(AccessibilityManager::class.java)
  private val touchExploration = AccessibilityManager.TouchExplorationStateChangeListener { syncReading() }
  /** Asks before a paste that could run commands, and the paste request it asks about. */
  private val pasteDialog = TerminalDialog(this)
  private var pasteAsked: ULong? = null
  private val tooLargeDialog = TerminalDialog(this)
  /** Tells a copy could not read all of its lines. */
  private val copyFailedDialog = TerminalDialog(this)
  /** Read from the thread that reads its screens too. */
  @Volatile internal var terminal: PaneTerminal? = null
    private set
  /** Numbers each read of a screen in the order it began, wherever it ran. */
  internal val reads = AtomicLong()
  /** The number of the read whose screen shows. */
  private var shownRead = 0L
  /** The Pane `terminal` shows, as machine, Workspace and Pane. */
  private var opened = emptyList<String>()
  private val events = TerminalEvents(this)
  private val frameRate = TerminalFrameRate(this) { appContext.currentActivity }
  /** The state `onState` last told. */
  private var told: TerminalState? = null
  /** Where the key row's keys settle, from the window's top, while the row shows. */
  private var rowTop: Int? = null
  private val density = resources.displayMetrics.density
  private val clipboardManager = context.getSystemService(ClipboardManager::class.java)
  /** What `onPasteboard` last told. */
  private var toldPasteboard: Boolean? = null
  private val clipChanged = ClipboardManager.OnPrimaryClipChangedListener { tellPasteboard() }
  /**
   * Until when a paste asked for while another window had the focus waits for the terminal's
   * window to have it, in `SystemClock.uptimeMillis`: see `paste`.
   */
  private var pasteWaits: Long? = null
  /** Whether Terminal Find is open, from `find` until `closeFind`. */
  private var finding = false
  /** What `onFind` last told. */
  private var toldFind: Map<String, Any>? = null
  /** The Find steps whose match the view has shown. */
  private var findSteps: ULong = 0u
  /** What `onTakesBack` last told. */
  private var toldBack = false
  private val focusChanged = ViewTreeObserver.OnGlobalFocusChangeListener { _, _ -> syncFocus() }
  /** The activity the view shows in, whose going to the background hides the terminal. */
  private var lifecycle: Lifecycle? = null
  private val lifecycleChanged = LifecycleEventObserver { _: LifecycleOwner, event: Lifecycle.Event ->
    when (event) {
      Lifecycle.Event.ON_START -> terminal?.setVisible(true)
      Lifecycle.Event.ON_STOP -> {
        terminal?.setVisible(false)
        pasteWaits = null
        // The person may have moved on by their return.
        copyFailedDialog.dismiss()
      }
      else -> Unit
    }
  }

  init {
    addView(announcer)
    addView(canvas)
    addView(input)
    input.activity = { appContext.currentActivity }
    input.onAttachMenu = { syncBack() }
    // The pick binds to the Pane and Session as the picker opens, not as the files arrive: this
    // view may be gone by then.
    input.onPick = { terminal?.pick(canvas.screen?.claim) }
    upload.onCancel = { terminal?.cancelUpload() }
    upload.onDismiss = { terminal?.dismissUpload() }
    upload.onRetry = { terminal?.retryUpload() }
    accessibility.text = { first, last -> terminal?.text(first, last) }
    accessibility.onShowKeyboard = { input.showKeyboard() }
    input.onTyped = typed@{ typed ->
      val terminal = terminal ?: return@typed
      selection.clear()
      // Bound to the claim of the screen shown: one that replaced it may not show yet.
      when (val delivery = terminal.send(canvas.screen?.claim, typed)) {
        Delivery.Sent -> Unit
        // The state it left, as when the connection refused it, comes first.
        Delivery.Unsent -> refused()
        is Delivery.TooLarge -> tellTooLarge(delivery.limit)
      }
      canvas.restartBlink()
    }
    input.onFocus = { syncBlink() }
    input.onRowTop = { top ->
      rowTop = top
      placeGrid()
    }
    input.onSlide = { fraction -> scroll.slide(fraction.toDouble()) }
    input.onComposing = { composing -> canvas.composing = composing }
    input.cursorRect = { cursorRect() }
    canvas.scroller = scroll
    canvas.images.pixels = { image -> terminal?.image(image) }
    canvas.overlay = selection::draw
    canvas.drawn = frameRate::drew
    scroll.onTop = { top ->
      canvas.scroll(top)
      input.cursorMoved()
      selection.follow()
      accessibility.moved()
    }
    scroll.onLine = { line, serial -> terminal?.scroll(line, serial) }
    scroll.onMoved = { canvas.showScrollBar() }
    scroll.onRest = {
      selection.rest()
      // Where each line is, once the lines stop.
      if (accessibility.reading) accessibility.refresh()
    }
    selection.select = { line, column, clicks -> terminal?.select(line, column, clicks) }
    selection.keep = { selected -> terminal?.keep(selected) }
    selection.onChange = { terminal?.selectionChanged() }
    selection.onCopy = { copied -> terminal?.copy(copied) }
    selection.onPaste = { paste() }
    selection.onAutoscroll = { pixels -> scroll.nudge(pixels) }
    selection.pasteable = { clipboardHasText() }
    selection.typing = { input.hasFocus() }
    selection.onTakesTap = { syncBack() }
    swipe.rowHeight = { canvas.rowHeight }
    swipe.onRows = rows@{ rows, phase, x, y ->
      val claim = touchClaim ?: return@rows
      val (column, row) = canvas.cell(x, y)
      terminal?.swipe(claim, rows, phase, column, row)
    }
    touch.onPointer = pointer@{ phase, x, y ->
      val claim = touchClaim ?: return@pointer
      val (column, row) = canvas.cell(x, y)
      terminal?.pointer(claim, phase, column, row)
    }
    touch.onTouch = {
      touchClaim = shownClaim
      terminal?.touched()
    }
    touch.onTake = { parent?.requestDisallowInterceptTouchEvent(true) }
    touch.linkAt = { x, y ->
      selection.cellIn(x, y)?.let { cell -> terminal?.linkAt(cell.line.toULong(), cell.column.toUShort()) }
    }
    touch.onOpenLink = { link -> onOpenLink(mapOf("url" to link.address)) }
    // Moving the lines takes down the keyboard Find's query has, as in a find on a page.
    scroll.onDrag = { if (findTyping()) hideFindKeyboard() }
  }

  // Touch exploration finds the upload's capsule first, then the lines, then the other views over
  // them, such as the keyboard's.
  override fun dispatchHoverEvent(event: MotionEvent): Boolean {
    if (upload.hits(event.x, event.y) && super.dispatchHoverEvent(event)) return true
    return accessibility.dispatchHoverEvent(event) || super.dispatchHoverEvent(event)
  }

  /** Whether the touch going on came down on the upload's capsule, which then has it all. */
  private var touchOnUpload = false

  override fun onInterceptTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) touchOnUpload = upload.hits(event.x, event.y)
    return !touchOnUpload && take(event)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (!touchOnUpload) take(event)
    return true
  }

  /** Follows a touch on the terminal; whether the terminal takes it from the views under it. */
  private fun take(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) frameRate.touched()
    val taken = touch.handle(event)
    // The views around it, such as a list it sits in, leave it the touch too.
    if (taken) parent?.requestDisallowInterceptTouchEvent(true)
    return taken
  }

  /**
   * The claim of the screen shown while it is live, which a gesture on it names. A screen left
   * from before, as while the terminal reconnects, may not be what the Session shows next, so a
   * gesture on it goes nowhere, and the terminal sends none named for a claim that went.
   */
  private val shownClaim: ULong?
    get() = canvas.screen?.claim?.takeIf { told == TerminalState.Live }

  /**
   * The claim shown as the last touch came down, which its gestures name to their end, rows that
   * coast on after it included: a claim that replaced it meanwhile shows none of what the finger
   * was on.
   */
  private var touchClaim: ULong? = null

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val width = right - left
    val height = bottom - top
    for (child in listOf(canvas, input)) {
      child.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
      child.layout(0, 0, width, height)
    }
    // A pixel, as TalkBack hears only from a view it could show.
    announcer.measure(MeasureSpec.makeMeasureSpec(1, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(1, MeasureSpec.EXACTLY))
    announcer.layout(0, 0, 1, 1)
    placeGrid()
    placeUpload()
  }

  /**
   * Lays the upload's view across the top, under the top app bar, with room for the capsule at
   * its tallest, so it never needs laying out again as the capsule changes.
   */
  private fun placeUpload() {
    val view = upload.view
    // Compose measures only in a window, which a view added as this one attaches joins only after
    // this view's onAttachedToWindow returns.
    if (!view.isAttachedToWindow) return
    val top = (inset.top * density).roundToInt() + (UPLOAD_GAP * density).roundToInt()
    val room = (UPLOAD_ROOM * density).roundToInt()
    view.measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(room, MeasureSpec.EXACTLY))
    view.layout(0, top, width, top + room)
  }

  /** Shows what the upload of attached files does now. */
  internal fun uploadChanged() {
    showUpload(terminal?.upload())
  }

  private fun showUpload(status: UploadStatus?) {
    upload.show(status)
    val uploading = status != null
    if (uploading != toldUpload) {
      toldUpload = uploading
      onUpload(mapOf("uploading" to uploading))
    }
  }

  /**
   * Lays the grid in the room the bars leave, which ends above the key row and the keyboard while
   * they are up, then fits the terminal to it.
   */
  private fun placeGrid() {
    val line = scroll.top
    val origin = IntArray(2).also(::getLocationInWindow)[1]
    val keyboard = rowTop?.let { max(0, origin + height - it) } ?: 0
    // On whole pixels, so the rows and their text lie on the screen's pixels.
    val pixels = { dp: Double -> (dp * density).roundToInt().toFloat() }
    val gap = pixels(if (fullScreen) FULL_SCREEN_GAP else inset.vertical)
    val bottom = (pixels(inset.bottom) + gap).coerceAtLeast(if (keyboard > 0) keyboard + gap else 0f)
    var top = pixels(if (fullScreen) inset.top else inset.top + inset.lead)
    if (fullScreen) {
      // Its last row ends the same way above the bar and the key row: the part of a row that is
      // left over goes above the grid, under the top app bar.
      val room = height - top - bottom
      val rows = floor(room / canvas.rowHeight + ROW_FITS)
      val over = room - rows * canvas.rowHeight
      if (rows > 0 && over > 0) top += floor(over)
    }
    val moved = bottom != canvas.inset.bottom
    val match = canvas.screen?.find?.currentLines
    val matchShown = match?.let { scroll.shows(it.first, it.last) } ?: false
    canvas.inset = Edges(
      left = pixels(inset.horizontal),
      top = top,
      right = pixels(inset.horizontal),
      bottom = bottom
    )
    // Lines moving through history pass through the gap above the grid up to the top app bar.
    canvas.clip = pixels(inset.top)
    scroll.rowHeight = canvas.rowHeight
    scroll.inset = canvas.inset
    scroll.layout()
    // The current match stays in view as the room for the lines changes.
    if (match != null && matchShown) scroll.reveal(match.first, match.last)
    // A keyboard that slides in or out takes the lines with it, as it does a text field's.
    if (moved && input.sliding) scroll.beginSlide(line)
    connect()
  }

  /** The cursor's cell, in the view's coordinates, or the grid's top-left without a cursor. */
  private fun cursorRect(): RectF = canvas.cursorRect() ?: RectF(
    canvas.inset.left, canvas.inset.top, canvas.inset.left + canvas.metrics.width, canvas.inset.top + canvas.rowHeight
  )

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    lifecycle = findViewTreeLifecycleOwner()?.lifecycle?.also { it.addObserver(lifecycleChanged) }
    clipboardManager.addPrimaryClipChangedListener(clipChanged)
    viewTreeObserver.addOnGlobalFocusChangeListener(focusChanged)
    accessibilityManager.addTouchExplorationStateChangeListener(touchExploration)
    // Over the lines, as the top app bar is. Compose finds its window only once on screen.
    if (upload.view.parent == null) addView(upload.view)
    // Placed once it is attached too, which happens after this returns, as React Native may not
    // lay this view out again.
    post { placeUpload() }
    connect()
    tellPasteboard()
    syncBlink()
  }

  override fun onDetachedFromWindow() {
    lifecycle?.removeObserver(lifecycleChanged)
    lifecycle = null
    clipboardManager.removePrimaryClipChangedListener(clipChanged)
    viewTreeObserver.removeOnGlobalFocusChangeListener(focusChanged)
    accessibilityManager.removeTouchExplorationStateChangeListener(touchExploration)
    close()
    frameRate.stop()
    removeView(upload.view)
    super.onDetachedFromWindow()
  }

  // Only the app in front learns of the clipboard, so another app's copy shows once it is again.
  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    tellPasteboard()
    syncFocus()
    val waits = pasteWaits
    if (hasWindowFocus && waits != null) {
      pasteWaits = null
      if (SystemClock.uptimeMillis() <= waits) input.paste()
    }
  }

  /** Whether the clipboard has text, without reading it. */
  private fun clipboardHasText() = clipboardManager.primaryClipDescription?.hasMimeType("text/*") == true

  /** Tells whether the clipboard has text, without reading it, when that changed. */
  private fun tellPasteboard() {
    if (!isAttachedToWindow || !hasWindowFocus()) return
    val text = clipboardHasText()
    if (text == toldPasteboard) return
    toldPasteboard = text
    onPasteboard(mapOf("text" to text))
  }

  /**
   * Puts what the terminal copied on the clipboard, as text and as HTML, or as text alone where
   * both are too large for it. Where even the text is, the person learns nothing was copied.
   */
  internal fun copy(text: String, html: String?) {
    val copied = html?.let { put(ClipData.newHtmlText(null, text, it)) } == true || put(ClipData.newPlainText(null, text))
    if (!copied) tellCopyTooLarge()
  }

  /**
   * Puts a program's copy on the clipboard while the terminal may still, and tells the Machine
   * whether the clipboard took it.
   */
  internal fun writeClipboard(id: ULong) {
    val terminal = terminal ?: return
    // Where the window lost the focus before the view heard, the write goes with the Pane's.
    syncFocus()
    val text = terminal.clipboardWriteText(id) ?: return
    terminal.clipboardWritten(id, put(ClipData.newPlainText(null, text)))
  }

  /**
   * Puts `clip` on the clipboard. Whether the system took it: a clip goes to it in one call, whose
   * room every call to the system in flight shares, so one too large for it, or that finds too
   * little room left, is refused rather than taken.
   */
  private fun put(clip: ClipData): Boolean {
    // A clip holds at least a byte for each of its characters, so one with more than the room is
    // refused before it is written out whole.
    val characters = (0 until clip.itemCount).sumOf { index ->
      val item = clip.getItemAt(index)
      (item.text?.length ?: 0).toLong() + (item.htmlText?.length ?: 0)
    }
    if (characters > CLIP_LIMIT) return false
    val parcel = Parcel.obtain()
    val size = try {
      clip.writeToParcel(parcel, 0)
      parcel.dataSize()
    } finally {
      parcel.recycle()
    }
    if (size > CLIP_LIMIT) return false
    return try {
      clipboardManager.setPrimaryClip(clip)
      true
    } catch (_: RuntimeException) {
      false
    }
  }

  /**
   * Answers a program's read of the clipboard: empty when it has no text, and nothing while the
   * system keeps it from this app, as when another window has the focus. The system tells the
   * person each time an app reads it, so it is read only for a read that may still be answered.
   * Only the clip's own text goes: a document it links to is never opened for a program.
   */
  internal fun readClipboard(id: ULong) {
    val terminal = terminal ?: return
    if (!terminal.clipboardReadable(id)) return
    val text = if (hasWindowFocus()) {
      clipboardManager.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString() ?: ""
    } else {
      null
    }
    terminal.clipboardText(id, text)
  }

  /** A program's bell, felt as a light tick while the app is in front. */
  internal fun ring() {
    if (lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == false) return
    performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    syncBlink()
    if (visibility != VISIBLE) frameRate.stop()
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
    val frames = TerminalFrameRate.fastest(display)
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
    syncFocus()
    syncReading()
    if (lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == false) terminal?.setVisible(false)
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

  /** Cancels the Pane's upload, as the pill's Cancel does. */
  fun cancelUpload() {
    terminal?.cancelUpload()
  }

  /**
   * Pastes the clipboard's text as Control-Alt-V does, asking first for a paste that could run
   * commands, also while the keyboard is down. One asked for from another window, as the More
   * menu, waits for the terminal's window to have the focus again, as the menu goes: until then
   * the Pane has none to paste in. Only for that long, though: the clipboard may hold something
   * else by the time the window has the focus again from anywhere else.
   */
  fun paste() {
    if (hasWindowFocus()) return input.paste()
    pasteWaits = SystemClock.uptimeMillis() + PASTE_WAITS
  }

  /**
   * Opens Terminal Find with no query, for the top app bar's field, which takes the keyboard. A
   * Selection goes, as the query takes the place of what was selected.
   */
  fun find() {
    val terminal = terminal ?: return
    if (!isAttachedToWindow) return
    selection.clear()
    if (finding) return
    finding = true
    terminal.find("")
    tellFind()
    syncFocus()
    syncBack()
  }

  /** Finds `query` while Terminal Find is open, in either case. */
  fun findQuery(query: String) {
    if (finding) terminal?.find(query)
  }

  /** Selects the next or previous match, which the view then moves to show. */
  fun findStep(step: FindStep) {
    if (finding) terminal?.findStep(step)
  }

  /**
   * Ends Terminal Find. The keyboard its query had goes back to the terminal, unless `keyboard` is
   * false, as when the Pane has no shell to type into.
   */
  fun closeFind(keyboard: Boolean = true) {
    if (!finding) return
    // A hardware keyboard stands in for the system's, as does a key typed into the query, which
    // left touch mode: typing goes back to the terminal with no system keyboard up.
    val hardware = resources.configuration.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
    val typing = findTyping() && (imeVisible() || hardware || !isInTouchMode)
    finding = false
    terminal?.find(null)
    tellFind()
    syncFocus()
    syncBack()
    if (typing && keyboard) input.showKeyboard()
  }

  /**
   * Whether Find's query has the focus, and with it any keyboard, while Find is open: the window's
   * focus is on a view other than the terminal's. Compose takes the focus for its field before the
   * field reports itself a text editor.
   */
  private fun findTyping(): Boolean {
    if (!finding) return false
    val focused = rootView.findFocus() ?: return false
    return focused !== input
  }

  private fun imeVisible() = ViewCompat.getRootWindowInsets(this)?.isVisible(WindowInsetsCompat.Type.ime()) == true

  private fun hideFindKeyboard() {
    val inputMethods = context.getSystemService(InputMethodManager::class.java)
    inputMethods.hideSoftInputFromWindow(windowToken, 0)
  }

  /**
   * Programs lose the clipboard, and hear focus leave, while Find's query takes the typing, or
   * another window has the focus, as a sheet, a menu or the paste dialog over the terminal does,
   * as on Desktop. The Pane's focus stays the paste's while its dialog asks, and follows this once
   * the paste goes.
   */
  private fun syncFocus() {
    terminal?.setFocused(!findTyping() && hasWindowFocus())
  }

  /**
   * Closes Attach's menu first, then clears a Selection, and its toolbar, as Android's text does,
   * then closes Find.
   */
  fun back() {
    when {
      input.attachMenuOpen -> input.attachMenuOpen = false
      selection.takesTap -> selection.clear()
      else -> closeFind()
    }
  }

  private fun syncBack() {
    val takes = input.attachMenuOpen || selection.takesTap || finding
    if (takes == toldBack) return
    toldBack = takes
    onTakesBack(mapOf("takes" to takes))
  }

  /** Tells whether Find is open and what it found, when that changed. */
  private fun tellFind(find: TerminalFind? = canvas.screen?.find) {
    val event = findEvent(finding, find)
    if (event == toldFind) return
    toldFind = event
    onFind(event)
  }

  private fun close() {
    closeFind(keyboard = false)
    findSteps = 0u
    terminal?.let {
      it.release()
      it.close()
    }
    terminal = null
    // The Pane's uploads go on, and the next terminal on it shows them.
    showUpload(null)
    opened = emptyList()
    told = null
    touchClaim = null
    dropAnnouncement()
    accessibility.refresh()
    swipe.stop()
    canvas.show(null)
    scroll.reset()
    selection.show(null)
    // Its paste went with its channel, and what a size limit dialog told and a copy that failed
    // were of its Pane.
    pasteDialog.dismiss()
    tooLargeDialog.dismiss()
    copyFailedDialog.dismiss()
    pasteAsked = null
    pasteWaits = null
  }

  /** Draws the terminal's latest screen, and tells a change of its state. */
  internal fun refresh() {
    val read = reads.incrementAndGet()
    show(read, terminal?.screen())
  }

  /**
   * Draws `screen`, read off the main thread from `terminal` as read number `read`, and tells a
   * change of the terminal's state. Says `false` when a read that began later already shows, so
   * the screen may be older than what shows and must be read again.
   */
  internal fun refresh(terminal: PaneTerminal, read: Long, screen: TerminalScreen?): Boolean {
    // Another terminal's screen; one opened since showed its own.
    if (terminal !== this.terminal) return true
    if (read < shownRead) return false
    show(read, screen)
    return true
  }

  private fun show(read: Long, screen: TerminalScreen?) {
    val terminal = terminal
    shownRead = read
    // Output waiting to be read aloud from a claim that went is not read over its next, even
    // where no screen of the reconnect between them showed.
    val claim = screen?.claim
    val before = canvas.screen?.claim
    if (claim != null && claim != before) dropAnnouncement()
    // Text still being composed, what the keyboard may delete again, and a paste waiting for the
    // window's focus were for the Session shown before.
    if (claim != null && before != null && claim != before) {
      input.startOver()
      pasteWaits = null
    }
    canvas.show(screen)
    scroll.show(screen)
    selection.show(screen)
    // A Session that ended has no screen, and its next shell starts on the grid a shell gets.
    // One that reconnects keeps its last screen meanwhile, and its layout with it.
    fullScreen = screen?.alternateScreen ?: false
    swipe.takes = screen?.place?.swipes == Swipes.PROGRAM
    touch.takesPointer = screen?.mouseTracking == true
    selection.programTaps = touch.takesPointer
    input.secure = terminal?.hiddenInput() ?: false
    input.cursorMoved()
    // Animations may have been turned off or on since.
    syncBlink()
    val find = screen?.find
    if (finding) tellFind(find)
    // A step shows the match it selected.
    if (find != null && find.steps != findSteps) {
      findSteps = find.steps
      find.currentLines?.let { scroll.reveal(it.first, it.last) }
    }
    val state = terminal?.state() ?: return
    if (state == told) return
    told = state
    onState(stateEvent(state))
    // Output from a claim that went is not read over what covers the Pane, nor over its next.
    if (state != TerminalState.Live) dropAnnouncement()
    // A Pane with no shell has no lines to find in, nor a keyboard to give back.
    if (state != TerminalState.Live && state != TerminalState.Connecting) closeFind(keyboard = false)
  }

  /** The Machine sends the terminal's text only while TalkBack explores by touch, which reads it. */
  private fun syncReading() {
    val reading = accessibilityManager.isTouchExplorationEnabled
    terminal?.setReading(reading)
    accessibility.reading = reading
    if (!reading) dropAnnouncement()
  }

  /**
   * The text TalkBack reads changed. It reads aloud, without interrupting, output a program wrote,
   * with what more comes within a moment, so a burst of output is read once, from its latest lines.
   */
  internal fun textChanged(announcement: String?) {
    accessibility.refresh()
    if (announcement == null || !accessibility.reading || !isAttachedToWindow) return
    if (terminal?.state() != TerminalState.Live) return
    announcing?.let {
      announcing = it + "\n" + announcement
      return
    }
    announcing = announcement
    val dropped = announcingDropped
    postDelayed({
      val text = announcing
      if (dropped != announcingDropped || terminal?.state() != TerminalState.Live || text == null) return@postDelayed
      announcing = null
      announce(latest(text, ANNOUNCE_LIMIT))
    }, ANNOUNCE_AFTER)
  }

  /**
   * Has TalkBack read `text` aloud, then takes it away again, so moving through the screen does
   * not come upon it. TalkBack has taken in the words by then, and reads them on regardless.
   */
  private fun announce(text: String) {
    removeCallbacks(unannounce)
    // The same words again are a change too.
    announcer.contentDescription = null
    announcer.contentDescription = text
    postDelayed(unannounce, ANNOUNCED_FOR)
  }

  private val unannounce = Runnable { announcer.contentDescription = null }

  /** Forgets the output waiting to be read aloud, and the wait for it. */
  private fun dropAnnouncement() {
    announcing = null
    announcingDropped += 1
  }

  /** The Machine refused what was sent, or the connection could not take it. */
  internal fun refused() {
    // The state it left comes first.
    refresh()
    onUnsent(emptyMap<String, Any>())
  }

  /** Tells the person a copy was too large for the clipboard, so nothing was copied. */
  private fun tellCopyTooLarge() {
    val text = copyTooLargeText ?: return
    if (!isAttachedToWindow) return
    tooLargeDialog.show(text.title, text.message, text.ok, null) {}
  }

  /**
   * Tells the person a copy copied nothing, as some of its lines could not be read, while the
   * terminal shows in front.
   */
  internal fun tellCopyFailed() {
    val text = copyFailedText ?: return
    if (!isAttachedToWindow || lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == false) return
    copyFailedDialog.show(text.title, text.message, text.ok, null) {}
  }

  /** Tells the person a paste held more than `limit` bytes, so nothing was sent. */
  private fun tellTooLarge(limit: UInt) {
    val text = pasteTooLargeText ?: return
    if (!isAttachedToWindow) return
    tooLargeDialog.show(text.title, text.message.replace("{limit}", memorySize(limit.toLong())), text.ok, null) {}
  }

  /**
   * Asks before the paste the Machine holds goes to the terminal, which then drops or sends it. A
   * dialog for a paste that no longer waits goes away: its answer would be for no paste. The
   * dialog takes the window's focus, while the Machine holds the Pane's for the paste, and the
   * keyboard comes back once it closes.
   */
  internal fun askToPaste() {
    val request = terminal?.pasteRequest()
    if (pasteDialog.shown && pasteAsked != request?.id) {
      pasteDialog.dismiss()
      pasteAsked = null
    }
    val terminal = terminal ?: return
    if (request == null || pasteDialog.shown) return
    val text = pasteText
    if (text == null || !isAttachedToWindow) return terminal.resolvePaste(request.id, false)
    // The terminal the paste was for, which the view may have let go of since. It answers only
    // the request this dialog shows.
    val asked = WeakReference(terminal)
    pasteAsked = request.id
    pasteDialog.show(text.title, if (request.risky) text.risky else text.lines, text.confirm, text.cancel) { confirm ->
      pasteAsked = null
      asked.get()?.resolvePaste(request.id, confirm)
    }
  }
}

/** The space between the top app bar and the upload of attached files, in dp. */
private const val UPLOAD_GAP = 8

/**
 * How far above the bar or the key row a program with the whole screen ends, in dp, the same over
 * both: the part of a row that is left over goes above the grid instead.
 */
private const val FULL_SCREEN_GAP = 9.0

/** A hair over, so a row that fits exactly still counts despite rounding, as the scroll's does. */
private const val ROW_FITS = 0.001f
/** The room under the top app bar the upload's capsule may take at its tallest, in dp. */
private const val UPLOAD_ROOM = 160

/**
 * The most a clip may take on its way to the system, in bytes: half the room a call to it has, so
 * the calls of other apps in flight leave it enough.
 */
private const val CLIP_LIMIT = 512 * 1024

/** How long a paste asked for from another window waits for the terminal's, in milliseconds. */
private const val PASTE_WAITS = 1000L

/** How long new output waits for more, in milliseconds, and the most of it read at once: the latest. */
private const val ANNOUNCE_AFTER = 500L
private const val ANNOUNCE_LIMIT = 1000
/** How long the words read aloud stay where TalkBack heard them, in milliseconds. */
private const val ANNOUNCED_FOR = 1000L

/** The last `limit` characters of `text`, a character cut in half left out. */
private fun latest(text: String, limit: Int): String {
  val tail = text.takeLast(limit)
  return if (tail.isNotEmpty() && tail.first().isLowSurrogate()) tail.drop(1) else tail
}

/** `bytes` in 1024s, as iOS writes a size of memory, such as "1 MB". */
private fun memorySize(bytes: Long): String {
  val units = listOf("bytes", "KB", "MB", "GB")
  var size = bytes.toDouble()
  var unit = 0
  while (size >= 1024 && unit < units.lastIndex) {
    size /= 1024
    unit += 1
  }
  return "${DecimalFormat("0.#").format(size)} ${units[unit]}"
}

/**
 * Terminal Find as JavaScript reads it: whether it is open, and while it is, how many matches it
 * found and the current one's place among them, from 1, once a step selected one.
 */
private fun findEvent(open: Boolean, find: TerminalFind?): Map<String, Any> {
  if (!open) return mapOf("open" to false)
  val event = mutableMapOf<String, Any>("open" to true, "matches" to (find?.matches ?: 0uL).toLong())
  find?.current?.let { event["current"] = it.toLong() }
  return event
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
 * that come before it gets there. Screens are read on a thread of their own, as copying a full
 * screen out of libspaceterm costs the main thread a good part of a frame.
 */
private class TerminalEvents(view: TerminalView) : TerminalListener {
  private val view = WeakReference(view)
  private val main = Handler(Looper.getMainLooper())
  private val pending = AtomicBoolean(false)
  /** The latest screen read, until the main thread takes it. */
  private val latest = AtomicReference<Read?>(null)

  override fun screenChanged() = schedule()

  override fun stateChanged() = schedule()

  override fun pasteRequested() {
    main.post { view.get()?.askToPaste() }
  }

  override fun copied(text: String, html: String?) {
    main.post { view.get()?.copy(text, html) }
  }

  override fun copyFailed() {
    main.post { view.get()?.tellCopyFailed() }
  }

  override fun clipboardWrite(id: ULong) {
    main.post { view.get()?.writeClipboard(id) }
  }

  override fun clipboardRead(id: ULong) {
    main.post { view.get()?.readClipboard(id) }
  }

  override fun bell() {
    main.post { view.get()?.ring() }
  }

  override fun textChanged(announcement: String?) {
    main.post { view.get()?.textChanged(announcement) }
  }

  override fun unsent() {
    main.post { view.get()?.refused() }
  }

  override fun uploadChanged() {
    main.post { view.get()?.uploadChanged() }
  }

  private fun schedule() {
    if (pending.getAndSet(true)) return
    reader.execute(::read)
  }

  private fun read() {
    // A change from here on reads again.
    pending.set(false)
    val terminal = view.get()?.terminal ?: return
    val number = view.get()?.reads?.incrementAndGet() ?: return
    val screen = try {
      terminal.screen()
    } catch (_: IllegalStateException) {
      // Closed meanwhile.
      return
    }
    if (latest.getAndSet(Read(terminal, number, screen)) != null) return
    main.post {
      val read = latest.getAndSet(null) ?: return@post
      if (view.get()?.refresh(read.terminal, read.number, read.screen) == false) schedule()
    }
  }

  private class Read(val terminal: PaneTerminal, val number: Long, val screen: TerminalScreen?)

  private companion object {
    /** Shared by every terminal: each read is brief. */
    val reader = Executors.newSingleThreadExecutor { work ->
      Thread({
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_DISPLAY)
        work.run()
      }, "TerminalScreens").apply { isDaemon = true }
    }
  }
}
