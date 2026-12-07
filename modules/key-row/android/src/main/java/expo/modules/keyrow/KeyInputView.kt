package expo.modules.keyrow

import android.content.ClipboardManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Rect
import android.os.SystemClock
import android.text.Editable
import android.text.InputType
import android.text.Selection
import android.view.Gravity
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.inputmethod.BaseInputConnection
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
import androidx.core.view.WindowInsetsCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import uniffi.spaceterm_mobile.Key
import uniffi.spaceterm_mobile.KeyInput
import uniffi.spaceterm_mobile.Latch
import uniffi.spaceterm_mobile.Latches
import uniffi.spaceterm_mobile.Modes
import uniffi.spaceterm_mobile.Modifiers
import uniffi.spaceterm_mobile.Modifier as KeyModifier
import uniffi.spaceterm_mobile.Typed

/**
 * What a terminal will take its keys through: a tap raises the system keyboard with the key row
 * over it, and each key, from either or from a hardware keyboard, is sent as the bytes a terminal
 * reads. It stands in for the terminal's own view until there is one, which will take this role
 * over.
 *
 * Android has no view that rides on the keyboard, so the row is drawn over the activity's content
 * while this view has the keyboard, on the keyboard's top edge as it moves.
 */
class KeyInputView(context: Context, appContext: AppContext) : ExpoView(context, appContext), RowActions {
  private val onSend by EventDispatcher()

  /** Whether it takes taps and keeps the keyboard. The keyboard goes down when it stops. */
  var active = true
    set(value) {
      field = value
      // Unfocusable while inactive, so focus cannot come back to it by itself.
      isFocusable = value
      if (!value) hideKeyboard()
    }

  /** The terminal's input modes, which change what some keys send. */
  var modes = Modes(applicationCursor = false, bracketedPaste = false)
    set(value) {
      field = value
      keys.setModes(value)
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

  init {
    // Focusable in touch mode only while it has the keyboard: a view that is gives focus back to
    // itself when it clears it, so the keyboard would not stay down.
    isFocusable = true
    setOnClickListener { if (active) showKeyboard() }
  }

  // A button TalkBack activates, as a tap raises the keyboard.
  override fun getAccessibilityClassName(): CharSequence = android.widget.Button::class.java.name

  private val inputMethods
    get() = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager

  private fun showKeyboard() {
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
    if (gainFocus && active) {
      showRow()
    } else {
      removeRow()
      removeCallbacks(putAway)
      accent = 0
      isFocusableInTouchMode = false
      // The keyboard's connection sends nothing once the keyboard is another view's or gone.
      dropConnection()
      // The keyboard goes down unless focus went to another text field, which keeps it. Focus
      // reaches that field after this view has lost it, so look once it has.
      post {
        if (!hasFocus() && rootView.findFocus()?.onCheckIsTextEditor() != true) {
          inputMethods.hideSoftInputFromWindow(windowToken, 0)
        }
      }
    }
  }

  override fun onDetachedFromWindow() {
    removeRow()
    removeCallbacks(putAway)
    dropConnection()
    super.onDetachedFromWindow()
  }

  /** Text still being composed goes with the connection, unsent. */
  private fun dropConnection() {
    for (connection in connections) connection.drop()
    connections.clear()
  }

  /** Reports what a key typed as the bytes xterm sends for it, for the echo. */
  private fun send(typed: Typed) {
    latches = keys.latches()
    val bytes = typed.bytes()
    if (bytes.isEmpty()) return
    onSend(mapOf("bytes" to bytes.map { it.toInt() and 0xff }))
  }

  // The row

  private fun showRow() {
    if (row != null) return
    val content = appContext.currentActivity?.findViewById<ViewGroup>(android.R.id.content) ?: return
    val view = ComposeView(content.context).apply {
      // The row takes taps without taking the focus, which would close the keyboard.
      isFocusable = false
      descendantFocusability = FOCUS_BLOCK_DESCENDANTS
      // Insets reach the views beside it too.
      consumeWindowInsets = false
      setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
      setContent { KeyRowTheme { KeyRow(this@KeyInputView) } }
    }
    content.addView(
      view,
      FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM)
    )
    row = view
  }

  private fun removeRow() {
    val view = row ?: return
    (view.parent as? ViewGroup)?.removeView(view)
    row = null
  }

  override fun press(key: RowKey) {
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

  override fun send(key: Key) = send(keys.press(key))

  override fun hold(): (Key) -> Unit {
    val hold = keys.beginHold()
    return { key -> if (!deletesComposing(key)) send(hold.send(key)) }
  }

  /** The row's Delete takes back text still being composed before it reaches the terminal. */
  private fun deletesComposing(key: Key) = key == Key.BACKSPACE && connections.any { it.deleteComposing() }

  override fun letGo() {
    latches = keys.latches()
  }

  private fun paste() {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val text = clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
    if (!text.isNullOrEmpty()) send(keys.paste(text))
  }

  override fun hide() = hideKeyboard()

  override fun keyboardGone() {
    // A hardware keyboard keeps the row up with no system keyboard.
    if (resources.configuration.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO) return
    // Switching keyboards takes one down before the next comes up, so only a keyboard still
    // gone a moment later was put away.
    removeCallbacks(putAway)
    postDelayed(putAway, KEYBOARD_SWITCH)
  }

  private val putAway = Runnable {
    val shown = ViewCompat.getRootWindowInsets(this)?.isVisible(WindowInsetsCompat.Type.ime()) == true
    if (!shown) hideKeyboard()
  }

  // The system keyboard

  override fun onCheckIsTextEditor() = true

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
    // A terminal takes keys as they are: no suggestions, corrections, or capitals, no full-screen
    // editor, and Enter as a key.
    outAttrs.inputType = InputType.TYPE_CLASS_TEXT or
      InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or
      InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    outAttrs.imeOptions = EditorInfo.IME_ACTION_NONE or
      EditorInfo.IME_FLAG_NO_ENTER_ACTION or
      EditorInfo.IME_FLAG_NO_EXTRACT_UI or
      EditorInfo.IME_FLAG_NO_FULLSCREEN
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

    override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
      if (!live) return false
      super.commitText(text, newCursorPosition)
      flush()
      return true
    }

    override fun finishComposingText(): Boolean {
      if (!live) return false
      super.finishComposingText()
      flush()
      return true
    }

    override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
      if (!live) return false
      val (before, after) = around { it.length }
      super.deleteSurroundingText(beforeLength, afterLength)
      deleteSent(beforeLength - before, afterLength - after)
      return true
    }

    override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean {
      if (!live) return false
      val (before, after) = around { Character.codePointCount(it, 0, it.length) }
      super.deleteSurroundingTextInCodePoints(beforeLength, afterLength)
      deleteSent(beforeLength - before, afterLength - after)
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
     * Past the text kept here, each character deleted is one Delete to the terminal. A keyboard
     * asking for more than a few words is clearing its field, as some keyboards' Clear does with
     * every character there is, which is not the terminal's to lose.
     */
    private fun deleteSent(before: Int, after: Int) {
      if (before > MOST_DELETED || after > MOST_DELETED) return
      repeat(before.coerceAtLeast(0)) { send(keys.press(Key.BACKSPACE)) }
      repeat(after.coerceAtLeast(0)) { send(keys.press(Key.FORWARD_DELETE)) }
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
      super.replaceText(start, end, text, newCursorPosition, textAttribute)
      flush()
      return true
    }

    // Handled here at once rather than queued, where a key could reach a view that took focus
    // meanwhile. Key events from a keyboard that has lost this view go nowhere.
    override fun sendKeyEvent(event: KeyEvent): Boolean {
      if (!live) return false
      dispatchKeyEvent(event)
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
    }

    /** Deletes the character before the cursor in text being composed, if there is any, for a
     * Delete key event. */
    fun deleteComposing(): Boolean {
      val editable: Editable = editable ?: return false
      if (!live || editable.isEmpty()) return false
      val at = Selection.getSelectionEnd(editable).takeIf { it >= 0 } ?: editable.length
      if (at > 0) editable.delete(Character.offsetByCodePoints(editable, at, -1), at)
      if (editable.isEmpty()) removeComposingSpans(editable)
      // The keyboard learns the text it is composing changed, and starts over from it.
      inputMethods.updateSelection(
        this@KeyInputView,
        Selection.getSelectionStart(editable),
        Selection.getSelectionEnd(editable),
        getComposingSpanStart(editable),
        getComposingSpanEnd(editable)
      )
      return true
    }

    private fun flush() {
      val editable = editable ?: return
      if (getComposingSpanStart(editable) != -1) return
      val text = editable.toString()
      editable.clear()
      if (text.isNotEmpty()) send(keys.typeText(text))
    }
  }

  // A hardware keyboard, and the keys the system keyboard sends as key events

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (!active || !hasFocus() || event.isMetaPressed) return super.onKeyDown(keyCode, event)
    if (keyCode == KeyEvent.KEYCODE_PASTE) {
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

operator fun Latches.get(modifier: KeyModifier): Latch = when (modifier) {
  KeyModifier.CONTROL -> control
  KeyModifier.OPTION -> option
  KeyModifier.SHIFT -> shift
}
