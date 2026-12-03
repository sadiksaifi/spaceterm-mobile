package expo.modules.keyrow

import android.content.ClipboardManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Rect
import android.os.SystemClock
import android.text.InputType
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
  /** The keyboard's connection now; an older one sends nothing. */
  private var connection: Connection? = null
  /** A hardware keyboard's accent waiting for the letter it goes on. */
  private var accent = 0

  init {
    // Focusable in touch mode only while it has the keyboard: a view that is gives focus back to
    // itself when it clears it, so the keyboard would not stay down.
    isFocusable = true
    setOnClickListener { if (active) showKeyboard() }
  }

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
      accent = 0
      isFocusableInTouchMode = false
      // The keyboard goes down unless focus went to another text field, which keeps it.
      if (rootView.findFocus()?.onCheckIsTextEditor() != true) inputMethods.hideSoftInputFromWindow(windowToken, 0)
    }
  }

  override fun onDetachedFromWindow() {
    removeRow()
    super.onDetachedFromWindow()
  }

  private fun send(bytes: ByteArray) {
    latches = keys.latches()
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
      is RowKey.Named -> send(keys.press(key.key))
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

  override fun hold(key: Key) = send(keys.hold(key))

  override fun release() {
    latches = keys.release()
  }

  private fun paste() {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val text = clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
    if (!text.isNullOrEmpty()) send(keys.paste(text))
  }

  override fun hide() = hideKeyboard()

  override fun keyboardGone() {
    // A hardware keyboard keeps the row up with no system keyboard.
    if (resources.configuration.hardKeyboardHidden != Configuration.HARDKEYBOARDHIDDEN_NO) hideKeyboard()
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
    return Connection().also { connection = it }
  }

  /**
   * Sends what the keyboard types once it is committed, and keeps only text still being
   * composed, which the keyboard can change or delete before it goes.
   */
  private inner class Connection : BaseInputConnection(this, true) {
    private var closed = false
    private val live get() = !closed && connection === this && active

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
      // Text being composed is here; past it, each character is one Delete to the terminal.
      val kept = editable?.length ?: 0
      super.deleteSurroundingText(beforeLength, afterLength)
      repeat((beforeLength - kept).coerceAtLeast(0)) { send(keys.press(Key.BACKSPACE)) }
      repeat(afterLength.coerceAtLeast(0)) { send(keys.press(Key.FORWARD_DELETE)) }
      return true
    }

    // Nothing kept here is past one code point per character that matters to the terminal.
    override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int) =
      deleteSurroundingText(beforeLength, afterLength)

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
      if (connection === this) connection = null
    }

    /** Deletes a character of the text being composed, if there is any, for a Delete key event. */
    fun deleteComposing(): Boolean {
      val editable = editable ?: return false
      if (!live || editable.isEmpty()) return false
      editable.delete(editable.length - 1, editable.length)
      if (editable.isEmpty()) removeComposingSpans(editable)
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
    if (keyCode == KeyEvent.KEYCODE_DEL && held == Modifiers(false, false, false) && connection?.deleteComposing() == true) {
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
    // An accent waits for the next character, and goes on it where they combine.
    if (char and KeyCharacterMap.COMBINING_ACCENT != 0) {
      accent = char and KeyCharacterMap.COMBINING_ACCENT_MASK
      return true
    }
    if (accent != 0) {
      char = KeyEvent.getDeadChar(accent, char).takeIf { it != 0 } ?: char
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
