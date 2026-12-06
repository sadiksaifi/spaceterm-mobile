import Libspaceterm
import UIKit

/**
 * Where a terminal takes its keys: a tap raises the system keyboard with the key row over it,
 * and each key, from either or a hardware keyboard, goes to `onTyped` with the row's modifiers
 * applied.
 */
public final class KeyInputView: UIView, UIKeyInput {
  /** What each key typed, for the terminal to send. */
  public var onTyped: ((Typed) -> Void)?
  /** Whether a tap now raises the keyboard. */
  public var takesTap: () -> Bool = { true }
  /** Told as the view takes the keys, with true, and as it lets them go. */
  public var onFocus: ((Bool) -> Void)?
  /** Whether it takes taps and keeps the keyboard. The keyboard goes down when it stops. */
  public var active = true {
    didSet {
      tap.isEnabled = active
      if !active { _ = resignFirstResponder() }
    }
  }

  private let keys = KeyInput()
  private lazy var row = KeyRow(keys: keys) { [weak self] typed in self?.send(typed) } hide: {
    [weak self] in _ = self?.resignFirstResponder()
  }
  private let tap = UITapGestureRecognizer()
  /**
   * True only while a tap raises the keyboard, which nothing else does. A screen that leaves gives
   * the keyboard back, once it has gone, to what had it as it left: here, a view on its way off
   * screen, so the keyboard would stay up out of sight and come back without rising.
   */
  private var tapping = false
  /** The hardware keys down now that this view sends itself rather than the system's input. */
  private var handled = Set<UIKeyboardHIDUsage>()
  /** The last of them, which repeats while held, and its next repeat. */
  private var heldKey: UIKey?
  /** The modifiers `heldKey` went down with. A key that typed a character stops repeating when
   * they change, since its character was made with them. */
  private var heldFlags: UIKeyModifierFlags = []
  private var keyRepeater: Timer?
  /** The hardware modifiers held now, which a repeat reads as they change. */
  private var flags: UIKeyModifierFlags = []

  public override init(frame: CGRect) {
    super.init(frame: frame)
    tap.addTarget(self, action: #selector(tapped))
    addGestureRecognizer(tap)
    // One element VoiceOver can find and activate, as a tap raises the keyboard.
    isAccessibilityElement = true
    accessibilityTraits = .button
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  // VoiceOver's activation raises the keyboard as a tap does.
  public override func accessibilityActivate() -> Bool {
    guard active, !isFirstResponder else { return false }
    raise()
    return true
  }

  @objc private func tapped() {
    if takesTap() { raise() }
  }

  /** Raises the keyboard as a tap does, as when the terminal takes it back from another view. */
  public func showKeyboard() {
    raise()
  }

  private func raise() {
    guard active, !isFirstResponder else { return }
    tapping = true
    defer { tapping = false }
    _ = becomeFirstResponder()
  }

  private func send(_ typed: Typed) {
    row.show(keys.latches())
    onTyped?(typed)
  }

  public override func willMove(toWindow window: UIWindow?) {
    super.willMove(toWindow: window)
    if window == nil {
      stopRepeat()
      _ = resignFirstResponder()
    }
  }

  public override func resignFirstResponder() -> Bool {
    stopRepeat()
    handled.removeAll()
    let resigned = super.resignFirstResponder()
    if resigned { onFocus?(false) }
    return resigned
  }

  // MARK: The system keyboard

  public override var canBecomeFirstResponder: Bool { active && window != nil }

  public override func becomeFirstResponder() -> Bool {
    guard tapping else { return false }
    let became = super.becomeFirstResponder()
    if became { onFocus?(true) }
    return became
  }
  public override var inputAccessoryView: UIView? { row }

  // Always true, so Delete reaches the terminal with nothing typed here.
  public var hasText: Bool { true }

  public func insertText(_ text: String) {
    send(keys.typeText(text: text))
  }

  public func deleteBackward() {
    send(keys.press(key: .backspace))
  }

  // MARK: A hardware keyboard

  // Command-V pastes, as in any text field, without asking first.
  public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    action == #selector(paste(_:)) ? UIPasteboard.general.hasStrings : false
  }

  public override func paste(_ sender: Any?) {
    guard let text = UIPasteboard.general.string, !text.isEmpty else { return }
    send(keys.paste(text: text))
  }

  /**
   * The keys the system keyboard has no text for, and characters typed with Control, which this
   * view sends itself and repeats while held. Other keys type through `insertText`, so the
   * system's layouts and Option's characters still work, and Command keeps its shortcuts.
   */
  public override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    observe(event)
    var rest = Set<UIPress>()
    for press in presses {
      guard let key = press.key, let typed = Self.typed(for: key, with: key.modifierFlags) else {
        rest.insert(press)
        continue
      }
      handled.insert(key.keyCode)
      send(typed(keys))
      startRepeat(key)
    }
    if !rest.isEmpty { super.pressesBegan(rest, with: event) }
  }

  public override func pressesChanged(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    observe(event)
    super.pressesChanged(presses.filter { !isHandled($0) }, with: event)
  }

  public override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    observe(event)
    super.pressesEnded(endPresses(presses), with: event)
  }

  public override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    observe(event)
    super.pressesCancelled(endPresses(presses), with: event)
  }

  /** The modifiers held now. A held key that typed a character stops repeating as soon as they
   * change, even if they change back before its next repeat. */
  private func observe(_ event: UIPressesEvent?) {
    guard let event else { return }
    flags = event.modifierFlags
    if let key = heldKey, Self.namedKeys[key.keyCode] == nil,
      flags.intersection(Self.chordFlags) != heldFlags
    {
      stopRepeat()
    }
  }

  private func isHandled(_ press: UIPress) -> Bool {
    press.key.map { handled.contains($0.keyCode) } ?? false
  }

  /**
   * Stops the repeat of a key among `presses` and returns the presses this view did not send,
   * matched by the key that went down, whatever the modifiers are now.
   */
  private func endPresses(_ presses: Set<UIPress>) -> Set<UIPress> {
    presses.filter { press in
      guard let code = press.key?.keyCode, handled.remove(code) != nil else { return true }
      if code == heldKey?.keyCode { stopRepeat() }
      return false
    }
  }

  /** What `key` sends with `flags` held, if this view sends it rather than the system's input. */
  private static func typed(for key: UIKey, with flags: UIKeyModifierFlags) -> ((KeyInput) -> Typed)? {
    if flags.contains(.command) { return nil }
    let held = Modifiers(
      control: flags.contains(.control), option: flags.contains(.alternate),
      shift: flags.contains(.shift))
    if let named = namedKeys[key.keyCode] {
      return { $0.pressWith(key: named, modifiers: held) }
    }
    guard held.control else { return nil }
    // The control character the layout made, as Control-Shift-/ makes 0x7f from ?, as the
    // character Control makes it from, so Control-J stays a line feed rather than Return; otherwise
    // the key's own character. The encoder applies Control to either. A letter is lowercase, as an
    // uppercase one means Shift, which Control-Shift-C, unlike Control-C, interrupts nothing with.
    let made = key.characters.unicodeScalars
    let text: String
    if made.count == 1, let byte = made.first?.value, byte < 0x20 || byte == 0x7f {
      text =
        switch byte {
        case 0x7f: "?"
        case 0: " "
        case 0x01...0x1a: String(UnicodeScalar(UInt8(byte + 0x60)))
        default: String(UnicodeScalar(UInt8(byte + 0x40)))
        }
    } else {
      text = key.charactersIgnoringModifiers
    }
    guard !text.isEmpty else { return nil }
    return { $0.typeWith(text: text, modifiers: held) }
  }

  private static let namedKeys: [UIKeyboardHIDUsage: Key] = [
    .keyboardEscape: .escape,
    .keyboardTab: .tab,
    .keyboardReturnOrEnter: .return,
    .keypadEnter: .return,
    .keyboardDeleteOrBackspace: .backspace,
    .keyboardDeleteForward: .forwardDelete,
    .keyboardUpArrow: .up,
    .keyboardDownArrow: .down,
    .keyboardLeftArrow: .left,
    .keyboardRightArrow: .right,
    .keyboardHome: .home,
    .keyboardEnd: .end,
    .keyboardPageUp: .pageUp,
    .keyboardPageDown: .pageDown,
  ]

  private static let chordFlags: UIKeyModifierFlags = [.control, .alternate, .shift, .command]

  /** A held key repeats after a moment, as the system's keys do. */
  private static let keyRepeatDelay: TimeInterval = 0.4
  private static let keyRepeatEvery: TimeInterval = 1.0 / 25

  private func startRepeat(_ key: UIKey) {
    stopRepeat()
    heldKey = key
    heldFlags = key.modifierFlags.intersection(Self.chordFlags)
    scheduleRepeat(after: Self.keyRepeatDelay)
  }

  /** The next repeat, with the modifiers held then; one let go since stops a chord that needs it. */
  private func scheduleRepeat(after interval: TimeInterval) {
    let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
      guard let self, let key = self.heldKey else { return }
      if Self.namedKeys[key.keyCode] == nil,
        self.flags.intersection(Self.chordFlags) != self.heldFlags
      {
        return self.stopRepeat()
      }
      guard let typed = Self.typed(for: key, with: self.flags) else { return self.stopRepeat() }
      self.send(typed(self.keys))
      self.scheduleRepeat(after: Self.keyRepeatEvery)
    }
    RunLoop.main.add(timer, forMode: .common)
    keyRepeater = timer
  }

  private func stopRepeat() {
    keyRepeater?.invalidate()
    keyRepeater = nil
    heldKey = nil
  }

  // A terminal takes keys as they are: no corrections, suggestions, or smart punctuation, so the
  // keyboard shows no prediction strip either.
  public var autocapitalizationType = UITextAutocapitalizationType.none
  public var autocorrectionType = UITextAutocorrectionType.no
  public var spellCheckingType = UITextSpellCheckingType.no
  public var smartQuotesType = UITextSmartQuotesType.no
  public var smartDashesType = UITextSmartDashesType.no
  public var smartInsertDeleteType = UITextSmartInsertDeleteType.no
  public var inlinePredictionType = UITextInlinePredictionType.no
  public var keyboardType = UIKeyboardType.default
  public var returnKeyType = UIReturnKeyType.default
}
