import ExpoModulesCore
import Libspaceterm
import UIKit

/**
 * What a terminal will take its keys through: a tap raises the system keyboard with the key row
 * over it, and each key, from either, is sent as the bytes a terminal reads. It stands in for the
 * terminal's own view until there is one, which will take this role over.
 */
final class KeyInputView: ExpoView, UIKeyInput {
  let onSend = EventDispatcher()
  /** Whether it takes taps and keeps the keyboard. The keyboard goes down when it stops. */
  var active = true {
    didSet {
      tap.isEnabled = active
      if !active { _ = resignFirstResponder() }
    }
  }
  /** The terminal's input modes, which change what some keys send. */
  var modes = Modes(applicationCursor: false, bracketedPaste: false) {
    didSet { keys.setModes(modes: modes) }
  }

  private let keys = KeyInput()
  private lazy var row = KeyRow(keys: keys) { [weak self] bytes in self?.send(bytes) } hide: {
    [weak self] in _ = self?.resignFirstResponder()
  }
  private let tap = UITapGestureRecognizer()
  /**
   * True only while a tap raises the keyboard, which nothing else does. A screen that leaves gives
   * the keyboard back, once it has gone, to what had it as it left: here, a view on its way off
   * screen, so the keyboard would stay up out of sight and come back without rising.
   */
  private var tapping = false
  /** The hardware key held now that this view sends itself, and its next repeat. */
  private var heldKey: UIKeyboardHIDUsage?
  private var keyRepeater: Timer?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    tap.addTarget(self, action: #selector(tapped))
    addGestureRecognizer(tap)
  }

  @objc private func tapped() {
    guard active, !isFirstResponder else { return }
    tapping = true
    defer { tapping = false }
    _ = becomeFirstResponder()
  }

  private func send(_ bytes: Data) {
    row.show(keys.latches())
    guard !bytes.isEmpty else { return }
    onSend(["bytes": bytes.map { Int($0) }])
  }

  override func willMove(toWindow window: UIWindow?) {
    super.willMove(toWindow: window)
    if window == nil {
      stopRepeat()
      _ = resignFirstResponder()
    }
  }

  override func resignFirstResponder() -> Bool {
    stopRepeat()
    return super.resignFirstResponder()
  }

  // MARK: The system keyboard

  override var canBecomeFirstResponder: Bool { active && window != nil }

  override func becomeFirstResponder() -> Bool {
    guard tapping else { return false }
    return super.becomeFirstResponder()
  }
  override var inputAccessoryView: UIView? { row }

  // Always true, so Delete reaches the terminal with nothing typed here.
  var hasText: Bool { true }

  func insertText(_ text: String) {
    send(keys.typeText(text: text))
  }

  func deleteBackward() {
    send(keys.press(key: .backspace))
  }

  // MARK: A hardware keyboard

  // Command-V pastes, as in any text field, without asking first.
  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    action == #selector(paste(_:)) ? UIPasteboard.general.hasStrings : false
  }

  override func paste(_ sender: Any?) {
    guard let text = UIPasteboard.general.string, !text.isEmpty else { return }
    send(keys.paste(text: text))
  }

  /**
   * The keys the system keyboard has no text for, and characters typed with Control, which this
   * view sends itself and repeats while held. Other keys type through `insertText`, so the
   * system's layouts and Option's characters still work, and Command keeps its shortcuts.
   */
  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var rest = Set<UIPress>()
    for press in presses {
      guard let key = press.key, let bytes = Self.bytes(for: key) else {
        rest.insert(press)
        continue
      }
      send(bytes(keys))
      startRepeat(key.keyCode) { [weak self] in
        guard let self else { return }
        self.send(bytes(self.keys))
      }
    }
    if !rest.isEmpty { super.pressesBegan(rest, with: event) }
  }

  override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    super.pressesEnded(endPresses(presses), with: event)
  }

  override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    super.pressesCancelled(endPresses(presses), with: event)
  }

  /** Stops the repeat of a key among `presses` and returns the presses this view did not send. */
  private func endPresses(_ presses: Set<UIPress>) -> Set<UIPress> {
    presses.filter { press in
      guard let key = press.key, Self.bytes(for: key) != nil else { return true }
      if key.keyCode == heldKey { stopRepeat() }
      return false
    }
  }

  /** What `key` sends, if this view sends it rather than the system's text input. */
  private static func bytes(for key: UIKey) -> ((KeyInput) -> Data)? {
    let flags = key.modifierFlags
    if flags.contains(.command) { return nil }
    let held = Modifiers(
      control: flags.contains(.control), option: flags.contains(.alternate),
      shift: flags.contains(.shift))
    if let named = namedKeys[key.keyCode] {
      return { $0.pressWith(key: named, modifiers: held) }
    }
    let text = key.charactersIgnoringModifiers
    guard held.control, !text.isEmpty else { return nil }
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

  /** A held key repeats after a moment, as the system's keys do. */
  private static let keyRepeatDelay: TimeInterval = 0.4
  private static let keyRepeatEvery: TimeInterval = 1.0 / 25

  private func startRepeat(_ code: UIKeyboardHIDUsage, _ send: @escaping () -> Void) {
    stopRepeat()
    heldKey = code
    scheduleRepeat(after: Self.keyRepeatDelay, send)
  }

  private func scheduleRepeat(after interval: TimeInterval, _ send: @escaping () -> Void) {
    let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
      guard let self, self.heldKey != nil else { return }
      send()
      self.scheduleRepeat(after: Self.keyRepeatEvery, send)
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
  var autocapitalizationType = UITextAutocapitalizationType.none
  var autocorrectionType = UITextAutocorrectionType.no
  var spellCheckingType = UITextSpellCheckingType.no
  var smartQuotesType = UITextSmartQuotesType.no
  var smartDashesType = UITextSmartDashesType.no
  var smartInsertDeleteType = UITextSmartInsertDeleteType.no
  var inlinePredictionType = UITextInlinePredictionType.no
  var keyboardType = UIKeyboardType.default
  var returnKeyType = UIReturnKeyType.default
}
