package expo.modules.keyrow

import android.app.Activity
import android.content.ClipboardManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.os.SystemClock
import android.text.Editable
import android.text.InputType
import android.text.Selection
import android.view.Gravity
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.CursorAnchorInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import uniffi.spaceterm_mobile.Attachment
import uniffi.spaceterm_mobile.Key
import uniffi.spaceterm_mobile.KeyInput
import uniffi.spaceterm_mobile.Latch
import uniffi.spaceterm_mobile.Latches
import uniffi.spaceterm_mobile.Modifiers
import uniffi.spaceterm_mobile.Modifier as KeyModifier
import uniffi.spaceterm_mobile.Typed

/**
 * Where a terminal takes its keys: a tap raises the system keyboard with the key row over it, and
 * each key, from either or a hardware keyboard, goes to `onTyped` with the row's modifiers
 * applied. Text an input method composes stays with the keyboard, shown through `onComposing`,
 * until it is committed; only then does it go to `onTyped`, as on Desktop.
 *
 * Android has no view that rides on the keyboard, so the row is drawn over the activity's content
 * while this view has the keyboard, on the keyboard's top edge as it moves, and goes down with it.
 */
class KeyInputView(context: Context) : View(context), RowActions {
  /** What each key typed, for the terminal to send. */
  var onTyped: ((Typed) -> Unit)? = null

  /**
   * Asked as the key row's Attach button opens a picker: where the files picked go, together, in
   * the order picked, with whether any picked with them could not be read. `null` opens none.
   */
  var onPick: (() -> ((List<Attachment>, Boolean) -> Unit)?)? = null

  /** The activity the view shows in, which shows the pickers for Attach. */
  var activity: () -> Activity? = { null }

  /** The words of the key row's Attach button and its menu. */
  override var attachText by mutableStateOf(AttachText())

  /** Whether a tap now raises the keyboard. */
  var takesTap: () -> Boolean = { true }

  /** Told as the view takes the keys, with true, and as it lets them go. */
  var onFocus: ((Boolean) -> Unit)? = null

  /**
   * The text an input method is composing and its caret, each time they change; `null` once it
   * is committed or dropped, and throughout a password's composition.
   */
  var onComposing: ((Composing?) -> Unit)? = null

  /**
   * Where the top of the row's keys settles as the keyboard comes and goes, in pixels from the
   * window's top, each time that changes; `null` while the row is not over a keyboard. While
   * another field of the window has the keyboard, it is the keyboard's top instead. It is where
   * the keyboard ends up, not where it is on its way there: a change while `sliding` comes as the
   * keyboard starts to move, and `onSlide` follows it there.
   */
  var onRowTop: ((Int?) -> Unit)? = null

  /** How far the keyboard is on its way to where `onRowTop` last told, from 0 to 1, each frame. */
  var onSlide: ((Float) -> Unit)? = null

  /** Whether the keyboard is sliding in, out, or to another height. */
  var sliding = false
    private set

  /** Where the terminal's cursor is, in the view's coordinates, for the input method's candidates. */
  var cursorRect: () -> RectF? = { null }

  /**
   * Whether what is typed is a password, as at a prompt that hides it. The keyboard then neither
   * shows nor learns what is typed, and it changes while it is up. Text still being composed as
   * it changes goes unsent, as the person never committed it, least of all to a password.
   */
  var secure = false
    set(value) {
      if (value == field) return
      field = value
      startOver()
    }

  /** Whether it takes taps and keeps the keyboard. The keyboard goes down when it stops. */
  var active = true
    set(value) {
      field = value
      // Unfocusable while inactive, so focus cannot come back to it by itself.
      isFocusable = value
      if (!value) hideKeyboard()
    }

  private val keys = KeyInput()
  override var latches by mutableStateOf(keys.latches())
    private set
  private var row: ComposeView? = null
  /** When each modifier was last turned on by a tap, for a second tap that locks it. */
  private val turnedOn = mutableMapOf<KeyModifier, Long>()
  /**
   * The keyboard's connections since this view took focus. A keyboard may keep typing through one
   * opened before its latest, as one switched to does; one from before focus left sends nothing.
   */
  private val connections = mutableListOf<Connection>()
  /** A hardware keyboard's accent waiting for the letter it goes on. */
  private var accent = 0
  /** What `onComposing` last told. */
  private var composing: Composing? = null
  /** What `onRowTop` last told. */
  private var rowTop: Int? = null
  /** The row goes down with the keyboard, which takes it away once it is gone. */
  private var leaving = false
  /**
   * Another window, as a dialog, took the focus and the keyboard with it, for only as long as it
   * has the focus. Meanwhile, and until the keyboard is back, the row's top stays where it was,
   * so the terminal keeps its grid and a program does not redraw for the moment.
   */
  private var keyboardAway = false
  /** The keyboard's top, from the window's bottom, as its slide started and where it ends. */
  private var slideFrom = 0
  private var slideTo = 0
  /**
   * The text the keyboard typed since anything else was sent, over any number of its commits, its
   * last `TYPED_TAIL` units, which a keyboard deletes again by its length. A keyboard deletes only
   * what it typed through its connections since this view took focus.
   */
  private val typedTail = StringBuilder()
  /** Whether the keyboard wants to hear where the cursor is each time it moves. */
  private var cursorMonitored = false
  /** Where the keyboard last heard the cursor is, and what was being composed there. */
  private var toldAnchor: List<Any>? = null

  init {
    // Focusable in touch mode only while it has the keyboard: a view that is gives focus back to
    // itself when it clears it, so the keyboard would not stay down.
    isFocusable = true
    // The cursor shows that the terminal has the typing, so focus from a key draws no highlight.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) defaultFocusHighlightEnabled = false
    setOnClickListener { if (active && takesTap()) showKeyboard() }
    ViewCompat.setWindowInsetsAnimationCallback(this, KeyboardSlide())
  }

  // A button TalkBack activates, as a tap raises the keyboard.
  override fun getAccessibilityClassName(): CharSequence = android.widget.Button::class.java.name

  private val inputMethods
    get() = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

  /**
   * Lets go of text still being composed, unsent, and of what the keyboard typed, which it could
   * otherwise delete again, as when what it types into is no longer what that was typed for.
   */
  fun startOver() {
    if (!hasFocus()) return
    dropConnection()
    inputMethods.restartInput(this)
  }

  /** Raises the keyboard as a tap does, as when the terminal takes it back from another view. */
  fun showKeyboard() {
    if (!active) return
    isFocusableInTouchMode = true
    requestFocus()
    // Once the keyboard has connected to the focused view.
    post { if (hasFocus()) inputMethods.showSoftInput(this, 0) }
  }

  private fun hideKeyboard() {
    if (!hasFocus()) return
    // In touch mode this also clears its focus.
    isFocusableInTouchMode = false
    clearFocus()
  }

  override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
    super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
    onFocus?.invoke(gainFocus)
    if (gainFocus && active) {
      // A view that lost focus to no other text field is still the keyboard's, through the
      // connection dropped as focus left, which sends nothing; focus back, it connects anew.
      inputMethods.restartInput(this)
      showRow()
    } else {
      removeCallbacks(putAway)
      removeCallbacks(keyboardBack)
      // Focus that moves while another window has it, as from the More menu to Find's query,
      // finds the keyboard away still: the row's top stays until the field's keyboard comes up.
      keyboardAway = keyboardAway && !hasWindowFocus()
      accent = 0
      cursorMonitored = false
      isFocusableInTouchMode = false
      // The keyboard's connection sends nothing once the keyboard is another view's or gone.
      dropConnection()
      // The keyboard goes down unless focus went to another text field, which keeps it. Focus
      // reaches that field after this view has lost it, so look once it has.
      leaving = true
      post {
        if (hasFocus()) return@post
        if (rootView.findFocus()?.onCheckIsTextEditor() == true || !imeVisible()) return@post removeRow()
        inputMethods.hideSoftInputFromWindow(windowToken, 0)
        // The row goes down with the keyboard; a keyboard that does not go takes it at once.
        postDelayed(rowGone, KEYBOARD_SWITCH)
      }
    }
  }

  private val rowGone = Runnable { if (!hasFocus()) removeRow() }

  // Back from a dialog that took the window's focus, the keyboard it took comes back.
  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    removeCallbacks(keyboardBack)
    if (!hasWindowFocus) {
      if (hasFocus() && rowTop != null) keyboardAway = true
      return
    }
    val hardware = resources.configuration.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
    if (hasFocus() && active && !hardware && !imeVisible()) {
      // The keyboard went down with the focus, not because the person put it away.
      removeCallbacks(putAway)
      post { if (hasFocus() && hasWindowFocus()) inputMethods.showSoftInput(this, 0) }
      // A keyboard that does not start back up in that time stays down.
      if (keyboardAway) postDelayed(keyboardBack, KEYBOARD_SWITCH)
    } else if (keyboardAway && !hardware && !imeVisible() && rootView.findFocus()?.onCheckIsTextEditor() == true) {
      // Another text field took the focus meanwhile, and its keyboard comes up in place of this
      // one's, so the terminal's grid goes straight to the room it leaves.
      postDelayed(keyboardBack, KEYBOARD_SWITCH)
    } else {
      keyboardBack.run()
    }
  }

  private val keyboardBack = Runnable {
    if (!keyboardAway) return@Runnable
    keyboardAway = false
    tellRowTop()
  }

  private fun imeVisible() = ViewCompat.getRootWindowInsets(this)?.isVisible(WindowInsetsCompat.Type.ime()) == true

  override fun onDetachedFromWindow() {
    sliding = false
    keyboardAway = false
    removeCallbacks(keyboardBack)
    removeRow()
    removeCallbacks(putAway)
    removeCallbacks(rowGone)
    dropConnection()
    super.onDetachedFromWindow()
  }

  /** Text still being composed goes with the connection, unsent. */
  private fun dropConnection() {
    for (connection in connections) connection.drop()
    connections.clear()
    compose(null)
    typedTail.clear()
  }

  /** Sends `typed`, which is the keyboard's own text where `typing`, as `typedTail` keeps it. */
  private fun send(typed: Typed, typing: Boolean = false) {
    if (!typing) typedTail.clear()
    latches = keys.latches()
    // The row going down with the keyboard types nothing.
    if (hasFocus()) onTyped?.invoke(typed)
  }

  private fun compose(next: Composing?) {
    if (next == composing) return
    composing = next
    onComposing?.invoke(next)
    cursorMoved()
  }

  /**
   * Tells the keyboard where the cursor is now, if it asked to hear each time, so its candidates
   * and other popups stay by it.
   */
  fun cursorMoved() {
    if (cursorMonitored && hasFocus()) updateCursorAnchorInfo(again = false)
  }

  /**
   * Tells the keyboard where the cursor and the text being composed are, on the screen, unless
   * that is what it was last told and it did not ask `again`.
   */
  private fun updateCursorAnchorInfo(again: Boolean) {
    val rect = cursorRect() ?: return
    val origin = IntArray(2).also(::getLocationOnScreen)
    val text = composing?.text.orEmpty()
    val anchor = listOf(rect, origin.toList(), text)
    if (!again && anchor == toldAnchor) return
    toldAnchor = anchor
    val builder = CursorAnchorInfo.Builder()
      .setMatrix(Matrix().apply { setTranslate(origin[0].toFloat(), origin[1].toFloat()) })
      .setSelectionRange(text.length, text.length)
      .setInsertionMarkerLocation(rect.left, rect.top, rect.bottom, rect.bottom, CursorAnchorInfo.FLAG_HAS_VISIBLE_REGION)
    if (text.isNotEmpty()) builder.setComposingText(0, text)
    inputMethods.updateCursorAnchorInfo(this, builder.build())
  }

  /** Sends what is being composed as committed, as when a key of the row is tapped. */
  private fun commitComposing() {
    for (connection in connections) connection.commitComposing()
  }

  // The row

  private fun showRow() {
    leaving = false
    removeCallbacks(rowGone)
    if (row != null) return tellRowTop()
    val content = rootView.findViewById<ViewGroup>(android.R.id.content) ?: return
    val view = ComposeView(content.context).apply {
      // The row takes taps without taking the focus, which would close the keyboard.
      isFocusable = false
      descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
      // Insets reach the views beside it too.
      consumeWindowInsets = false
      setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
      setContent { AppTheme { KeyRow(this@KeyInputView) } }
      // Laid out again each frame the keyboard moves, as the row's room under it changes.
      addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> tellRowTop() }
    }
    content.addView(
      view,
      FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM)
    )
    row = view
  }

  private fun removeRow() {
    leaving = false
    removeCallbacks(rowGone)
    val view = row ?: return tellRowTop()
    row = null
    // A screen that animates away detaches this view while the window draws, the row among the
    // views it draws, and a view taken out then crashes the app; it goes once the frame is done.
    view.visibility = GONE
    view.post { (view.parent as? ViewGroup)?.removeView(view) }
    tellRowTop()
  }

  /**
   * Tells where the row's keys settle: on the keyboard where it ends up, or on the navigation bar
   * while a hardware keyboard stands in for the system's. A system keyboard on its way up or down
   * leaves it as it is until the keyboard starts to move, so the terminal moves with it. While
   * another field of the window has the keyboard, as Terminal Find's query does, the keyboard's
   * own top stands in for the row's.
   */
  private fun tellRowTop() {
    if (keyboardAway) return
    val content = row?.parent as? View
    val insets = ViewCompat.getRootWindowInsets(this)
    val ime = insets?.isVisible(WindowInsetsCompat.Type.ime()) == true
    val hardware = resources.configuration.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO
    val top = if (content == null) {
      insets?.takeIf { ime && isAttachedToWindow }?.let { rootView.height - it.getInsets(WindowInsetsCompat.Type.ime()).bottom }
    } else {
      content.takeIf { if (leaving) ime else ime || hardware }?.let {
        val below = insets?.getInsets(WindowInsetsCompat.Type.ime() or WindowInsetsCompat.Type.navigationBars())?.bottom ?: 0
        val origin = IntArray(2).also(it::getLocationInWindow)[1]
        origin + it.height - below - (rowHeight(ime).value * resources.displayMetrics.density).toInt()
      }
    }
    if (top == rowTop) return
    rowTop = top
    onRowTop?.invoke(top)
  }

  /** The keyboard's top, or the navigation bar's without it, from the window's bottom, in `insets`. */
  private fun keyboardEdge(insets: WindowInsetsCompat?): Int =
    insets?.getInsets(WindowInsetsCompat.Type.ime() or WindowInsetsCompat.Type.navigationBars())?.bottom ?: 0

  /**
   * Follows the system keyboard frame by frame as it slides: where it ends up goes to `onRowTop`
   * as it starts, then how far along it is to `onSlide` each frame, so the terminal moves with it
   * and the row on its edge, and resizes once.
   */
  private inner class KeyboardSlide : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
    private fun keyboard(animation: WindowInsetsAnimationCompat) = animation.typeMask and WindowInsetsCompat.Type.ime() != 0

    override fun onPrepare(animation: WindowInsetsAnimationCompat) {
      if (!keyboard(animation)) return
      slideFrom = keyboardEdge(ViewCompat.getRootWindowInsets(this@KeyInputView))
      sliding = true
    }

    override fun onStart(
      animation: WindowInsetsAnimationCompat,
      bounds: WindowInsetsAnimationCompat.BoundsCompat
    ): WindowInsetsAnimationCompat.BoundsCompat {
      if (keyboard(animation)) {
        slideTo = keyboardEdge(ViewCompat.getRootWindowInsets(this@KeyInputView))
        // The keyboard a dialog took comes back, as the window has the focus again.
        if (keyboardAway && hasWindowFocus() && imeVisible()) {
          removeCallbacks(keyboardBack)
          keyboardAway = false
        }
        tellRowTop()
      }
      return bounds
    }

    override fun onProgress(insets: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>): WindowInsetsCompat {
      if (!sliding || running.none(::keyboard)) return insets
      val span = slideTo - slideFrom
      onSlide?.invoke(if (span == 0) 1f else ((keyboardEdge(insets) - slideFrom).toFloat() / span).coerceIn(0f, 1f))
      return insets
    }

    override fun onEnd(animation: WindowInsetsAnimationCompat) {
      if (!keyboard(animation) || !sliding) return
      sliding = false
      onSlide?.invoke(1f)
      // The row went down with the keyboard. Once the system is done telling the views of it, as
      // a view taken away meanwhile breaks its walk through them.
      post { if (leaving && !imeVisible()) removeRow() }
    }
  }

  override fun press(key: RowKey) {
    // A key of the row commits what is being composed first, as tapping away from a text field does.
    if (!(key is RowKey.Named && key.key == Key.BACKSPACE) && key !is RowKey.Toggle) commitComposing()
    when (key) {
      is RowKey.Named -> if (!deletesComposing(key.key)) send(keys.press(key.key))
      is RowKey.Text -> send(keys.typeText(key.text))
      is RowKey.Toggle -> toggle(key.modifier)
      RowKey.Paste -> paste()
    }
  }

  private fun toggle(modifier: KeyModifier) {
    val now = SystemClock.uptimeMillis()
    val second = latches[modifier] == Latch.ON && now - (turnedOn[modifier] ?: Long.MIN_VALUE / 2) < DOUBLE_TAP
    val next = if (second) keys.doubleTap(modifier) else keys.tap(modifier)
    if (next[modifier] == Latch.ON) turnedOn[modifier] = now else turnedOn.remove(modifier)
    latches = next
  }

  override fun lock(modifier: KeyModifier) {
    latches = keys.doubleTap(modifier)
  }

  override fun turnOff(modifier: KeyModifier) {
    // A tap turns a modifier that is on or locked off.
    if (latches[modifier] != Latch.OFF) latches = keys.tap(modifier)
  }

  override fun send(key: Key) {
    commitComposing()
    send(keys.press(key))
  }

  override fun hold(): (Key) -> Unit {
    val hold = keys.beginHold()
    return { key ->
      if (key != Key.BACKSPACE) commitComposing()
      if (!deletesComposing(key)) send(hold.send(key))
    }
  }

  /** The row's Delete takes back text still being composed before it reaches the terminal. */
  private fun deletesComposing(key: Key) = key == Key.BACKSPACE && connections.any { it.deleteComposing() }

  override fun letGo() {
    latches = keys.latches()
  }

  /**
   * Types what is on the clipboard, as Control-Alt-V does, also while the keyboard is down, as from
   * the terminal's toolbar or the More menu.
   */
  fun paste() {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val text = clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
    if (text.isNullOrEmpty()) return
    commitComposing()
    typedTail.clear()
    latches = keys.latches()
    onTyped?.invoke(keys.paste(text))
  }

  override fun hide() = hideKeyboard()

  override fun attach(source: AttachmentSource) {
    commitComposing()
    val activity = activity() ?: return
    val attach = onPick?.invoke() ?: return
    // The keyboard goes down under the picker, and comes back once it closes.
    val typing = hasFocus() && imeVisible()
    AttachmentPicker.pick(
      activity,
      source,
      closed = { if (typing && isAttachedToWindow) showKeyboard() },
      done = attach
    )
  }

  override var attachMenuOpen: Boolean
    get() = menuOpen
    set(value) {
      if (value == menuOpen) return
      menuOpen = value
      onAttachMenu?.invoke()
    }
  private var menuOpen by mutableStateOf(false)

  /** Attach's menu opened or closed: see `attachMenuOpen`. */
  var onAttachMenu: (() -> Unit)? = null

  override fun keyboardGone() {
    // A hardware keyboard keeps the row up with no system keyboard.
    if (resources.configuration.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO) return
    // Switching keyboards takes one down before the next comes up, so only a keyboard still
    // gone a moment later was put away.
    removeCallbacks(putAway)
    postDelayed(putAway, KEYBOARD_SWITCH)
  }

  private val putAway = Runnable {
    // A dialog that took the window's focus took the keyboard with it, not the person.
    if (!hasWindowFocus()) return@Runnable
    val shown = ViewCompat.getRootWindowInsets(this)?.isVisible(WindowInsetsCompat.Type.ime()) == true
    if (!shown) hideKeyboard()
  }

  // The system keyboard

  override fun onCheckIsTextEditor() = true

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
    // A terminal takes keys as they are: no suggestions, corrections, or capitals, nothing learned
    // from what is typed, no full-screen editor, and Enter as a key. Input methods that compose,
    // as for Chinese or a glided word, still may. A password is a password field's.
    outAttrs.inputType = InputType.TYPE_CLASS_TEXT or
      if (secure) InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    outAttrs.imeOptions = EditorInfo.IME_ACTION_NONE or
      EditorInfo.IME_FLAG_NO_ENTER_ACTION or
      EditorInfo.IME_FLAG_NO_EXTRACT_UI or
      EditorInfo.IME_FLAG_NO_FULLSCREEN or
      EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
    outAttrs.initialSelStart = 0
    outAttrs.initialSelEnd = 0
    return Connection().also { connections += it }
  }

  /**
   * Sends what the keyboard types once it is committed, and keeps only text still being
   * composed, which the keyboard can change or delete before it goes.
   */
  private inner class Connection : BaseInputConnection(this, true) {
    private var closed = false
    private var dropped = false
    private val live get() = !closed && !dropped && active && hasFocus()

    /** Focus left: text still being composed goes unsent, and nothing more is. */
    fun drop() {
      dropped = true
      editable?.clear()
    }

    // Text that replaces what is being composed is its commit; other text is typed.
    override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
      if (!live) return false
      val committing = isComposing()
      super.commitText(text, newCursorPosition)
      flush(committing)
      return true
    }

    override fun finishComposingText(): Boolean {
      if (!live) return false
      super.finishComposingText()
      flush(true)
      return true
    }

    override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean {
      if (!live) return false
      super.setComposingText(text, newCursorPosition)
      flush(true)
      return true
    }

    override fun setComposingRegion(start: Int, end: Int): Boolean {
      if (!live) return false
      super.setComposingRegion(start, end)
      flush(true)
      return true
    }

    override fun setSelection(start: Int, end: Int): Boolean {
      if (!live) return false
      super.setSelection(start, end)
      tellComposing()
      return true
    }

    /**
     * Sends what is being composed as committed, as when the keys go elsewhere, and tells the
     * keyboard, which otherwise goes on composing it.
     */
    fun commitComposing() {
      val editable = editable ?: return
      if (!live || !isComposing()) return
      removeComposingSpans(editable)
      flush(true)
      inputMethods.restartInput(this@KeyInputView)
    }

    private fun isComposing(): Boolean = editable?.let { getComposingSpanStart(it) != -1 } == true

    override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
      if (!live) return false
      val (before, after) = around { it.length }
      super.deleteSurroundingText(beforeLength, afterLength)
      deleteSent(beforeLength - before, afterLength - after, codePoints = false)
      tellComposing()
      if (beforeLength > before || afterLength > after) tellSelection()
      return true
    }

    override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean {
      if (!live) return false
      val (before, after) = around { Character.codePointCount(it, 0, it.length) }
      super.deleteSurroundingTextInCodePoints(beforeLength, afterLength)
      deleteSent(beforeLength - before, afterLength - after, codePoints = true)
      tellComposing()
      if (beforeLength > before || afterLength > after) tellSelection()
      return true
    }

    /**
     * The text kept here that a surrounding delete can take, measured by `size`: before and after
     * the selection and the text being composed, which such a delete leaves as it is.
     */
    private fun around(size: (CharSequence) -> Int): Pair<Int, Int> {
      val editable = editable ?: return 0 to 0
      val ends = listOf(
        Selection.getSelectionStart(editable),
        Selection.getSelectionEnd(editable),
        getComposingSpanStart(editable),
        getComposingSpanEnd(editable)
      ).filter { it >= 0 }.ifEmpty { listOf(editable.length) }
      return size(editable.subSequence(0, ends.min())) to size(editable.subSequence(ends.max(), editable.length))
    }

    /**
     * Past the text kept here, each character deleted is one Delete to the terminal, counted in
     * the text the keyboard last typed where it reaches into that: a keyboard deletes an emoji it
     * typed by its two UTF-16 units, or by `codePoints`. A keyboard asking for more than a few
     * words is clearing its field, as some keyboards' Clear does with every character there is,
     * which is not the terminal's to lose.
     */
    private fun deleteSent(before: Int, after: Int, codePoints: Boolean) {
      if (before > MOST_DELETED || after > MOST_DELETED) return
      var left = before.coerceAtLeast(0)
      var characters = 0
      var end = typedTail.length
      while (left > 0 && end > 0) {
        val point = Character.codePointBefore(typedTail, end)
        end -= Character.charCount(point)
        left -= if (codePoints) 1 else Character.charCount(point)
        characters += 1
      }
      val rest = typedTail.substring(0, end)
      repeat(characters + left.coerceAtLeast(0)) { send(keys.press(Key.BACKSPACE)) }
      repeat(after.coerceAtLeast(0)) { send(keys.press(Key.FORWARD_DELETE)) }
      typedTail.append(rest)
    }

    // Only keyboards on Android 14 and later call it.
    @android.annotation.TargetApi(34)
    override fun replaceText(
      start: Int,
      end: Int,
      text: CharSequence,
      newCursorPosition: Int,
      textAttribute: android.view.inputmethod.TextAttribute?
    ): Boolean {
      if (!live) return false
      // Only text kept here can be replaced; what has gone to the terminal stays as it went.
      val kept = editable?.length ?: 0
      if (minOf(start, end) < 0 || maxOf(start, end) > kept) return false
      val committing = isComposing()
      super.replaceText(start, end, text, newCursorPosition, textAttribute)
      flush(committing)
      return true
    }

    // Handled here at once rather than queued, where a key could reach a view that took focus
    // meanwhile. Key events from a keyboard that has lost this view go nowhere.
    override fun sendKeyEvent(event: KeyEvent): Boolean {
      if (!live) return false
      dispatchKeyEvent(event)
      return true
    }

    override fun requestCursorUpdates(cursorUpdateMode: Int): Boolean {
      if (!live) return false
      cursorMonitored = cursorUpdateMode and InputConnection.CURSOR_UPDATE_MONITOR != 0
      if (cursorUpdateMode and InputConnection.CURSOR_UPDATE_IMMEDIATE != 0) updateCursorAnchorInfo(again = true)
      return true
    }

    override fun performContextMenuAction(id: Int): Boolean {
      if (!live) return false
      if (id == android.R.id.paste || id == android.R.id.pasteAsPlainText) paste()
      return true
    }

    /** Text still being composed goes with the connection, unsent. */
    override fun closeConnection() {
      closed = true
      editable?.clear()
      super.closeConnection()
      connections -= this
      if (connections.isEmpty()) compose(null)
    }

    /** Deletes the character before the cursor in text being composed, if there is any, for a
     * Delete key event. */
    fun deleteComposing(): Boolean {
      val editable: Editable = editable ?: return false
      if (!live || editable.isEmpty()) return false
      val at = Selection.getSelectionEnd(editable).takeIf { it >= 0 } ?: editable.length
      if (at > 0) editable.delete(Character.offsetByCodePoints(editable, at, -1), at)
      if (editable.isEmpty()) removeComposingSpans(editable)
      tellComposing()
      // The keyboard learns the text it is composing changed, and starts over from it.
      tellSelection()
      return true
    }

    /**
     * Sends the text kept here once nothing in it is being composed: as committed composition when
     * `committing`, otherwise as typed. Text still being composed is told instead.
     */
    private fun flush(committing: Boolean) {
      val editable = editable ?: return
      if (getComposingSpanStart(editable) != -1) return tellComposing()
      val text = editable.toString()
      editable.clear()
      tellComposing()
      if (text.isEmpty()) return
      send(if (committing) keys.commit(text) else keys.typeText(text), typing = true)
      typedTail.append(text)
      if (typedTail.length > TYPED_TAIL) {
        // On a character's start, never inside one.
        var cut = typedTail.length - TYPED_TAIL
        if (Character.isLowSurrogate(typedTail[cut])) cut += 1
        typedTail.delete(0, cut)
      }
      tellSelection()
    }

    /**
     * Tells the keyboard the text it can see now, which is only what is being composed: what went
     * to the terminal is gone from here. Otherwise it goes on suggesting from, and deleting by,
     * text it believes is still before the cursor.
     */
    private fun tellSelection() {
      val editable = editable ?: return
      inputMethods.updateSelection(
        this@KeyInputView,
        Selection.getSelectionStart(editable),
        Selection.getSelectionEnd(editable),
        getComposingSpanStart(editable),
        getComposingSpanEnd(editable)
      )
    }

    /**
     * Tells the text being composed and its caret, from the start of the composing text. A
     * password's stays with the keyboard until it is committed: it neither draws over the
     * terminal nor goes to the keyboard's cursor updates.
     */
    private fun tellComposing() {
      val editable = editable
      val start = editable?.let { getComposingSpanStart(it) } ?: -1
      val end = editable?.let { getComposingSpanEnd(it) } ?: -1
      if (secure || editable == null || start < 0 || end <= start) return compose(null)
      val caret = Selection.getSelectionEnd(editable).coerceIn(start, end) - start
      compose(Composing(editable.subSequence(start, end).toString(), caret))
    }
  }

  // A hardware keyboard, and the keys the system keyboard sends as key events

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (!active || !hasFocus()) return super.onKeyDown(keyCode, event)
    // Control-Alt-V pastes, as in Termux: the system keeps every Meta combination, so Meta-V never
    // comes, and Control-V and Control-Shift-V are the program's.
    val pastes = keyCode == KeyEvent.KEYCODE_V && event.isCtrlPressed && event.isAltPressed && !event.isShiftPressed
    if (keyCode == KeyEvent.KEYCODE_PASTE || pastes) {
      paste()
      return true
    }
    val held = Modifiers(control = event.isCtrlPressed, option = event.isAltPressed, shift = event.isShiftPressed)
    // A keyboard's Delete takes back text still being composed before it reaches the terminal.
    if (keyCode == KeyEvent.KEYCODE_DEL && held == Modifiers(false, false, false) && connections.any { it.deleteComposing() }) {
      return true
    }
    NAMED_KEYS[keyCode]?.let { key ->
      accent = 0
      send(keys.pressWith(key, held))
      return true
    }
    // Right Alt is AltGr where the layout gives it characters of its own, as German's @ on Q;
    // otherwise Alt is the terminal's Meta, and Control too is applied by the terminal.
    val noControl = event.metaState and KeyEvent.META_CTRL_MASK.inv()
    val plain = event.getUnicodeChar(noControl and KeyEvent.META_ALT_MASK.inv())
    val altGr = if (event.metaState and KeyEvent.META_ALT_RIGHT_ON != 0) event.getUnicodeChar(noControl) else 0
    val layout = altGr != 0 && altGr != plain
    var char = if (layout) altGr else plain
    if (char == 0) return super.onKeyDown(keyCode, event)
    // An accent waits for the next character, and goes on it where they combine. Where they do
    // not, or another accent comes, the accent goes alone first; the same accent twice goes once.
    if (char and KeyCharacterMap.COMBINING_ACCENT != 0) {
      val waiting = accent
      val next = char and KeyCharacterMap.COMBINING_ACCENT_MASK
      accent = if (waiting == next) 0 else next
      if (waiting != 0) send(keys.typeText(String(Character.toChars(waiting))))
      return true
    }
    if (accent != 0) {
      val combined = KeyEvent.getDeadChar(accent, char)
      if (combined == 0) send(keys.typeText(String(Character.toChars(accent))))
      char = combined.takeIf { it != 0 } ?: char
      accent = 0
    }
    val text = String(Character.toChars(char))
    val meta = held.option && !layout
    send(
      if (held.control || meta) keys.typeWith(text, Modifiers(control = held.control, option = meta, shift = false))
      else keys.typeText(text)
    )
    return true
  }

  private companion object {
    /** Two taps on a modifier this close together, in milliseconds, lock it. */
    const val DOUBLE_TAP = 350L

    /** How long, in milliseconds, a keyboard may be gone while another takes its place. */
    const val KEYBOARD_SWITCH = 500L

    /** The most characters past its own text a keyboard deletes as keys to the terminal. */
    const val MOST_DELETED = 64

    /** How much of what the keyboard typed, in UTF-16 units, its deletes are counted in. */
    const val TYPED_TAIL = 64

    val NAMED_KEYS = mapOf(
      KeyEvent.KEYCODE_ESCAPE to Key.ESCAPE,
      KeyEvent.KEYCODE_TAB to Key.TAB,
      KeyEvent.KEYCODE_ENTER to Key.RETURN,
      KeyEvent.KEYCODE_NUMPAD_ENTER to Key.RETURN,
      KeyEvent.KEYCODE_DEL to Key.BACKSPACE,
      KeyEvent.KEYCODE_FORWARD_DEL to Key.FORWARD_DELETE,
      KeyEvent.KEYCODE_DPAD_UP to Key.UP,
      KeyEvent.KEYCODE_DPAD_DOWN to Key.DOWN,
      KeyEvent.KEYCODE_DPAD_LEFT to Key.LEFT,
      KeyEvent.KEYCODE_DPAD_RIGHT to Key.RIGHT,
      KeyEvent.KEYCODE_MOVE_HOME to Key.HOME,
      KeyEvent.KEYCODE_MOVE_END to Key.END,
      KeyEvent.KEYCODE_PAGE_UP to Key.PAGE_UP,
      KeyEvent.KEYCODE_PAGE_DOWN to Key.PAGE_DOWN
    )
  }
}

/** What an input method is composing, and where its caret is in it, in UTF-16 units. */
data class Composing(val text: String, val caret: Int)

operator fun Latches.get(modifier: KeyModifier): Latch = when (modifier) {
  KeyModifier.CONTROL -> control
  KeyModifier.OPTION -> option
  KeyModifier.SHIFT -> shift
}
