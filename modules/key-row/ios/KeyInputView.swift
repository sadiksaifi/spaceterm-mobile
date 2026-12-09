import Libspaceterm
import UIKit

/**
 * Where a terminal takes its keys: a tap raises the system keyboard with the key row over it,
 * and each key, from either or a hardware keyboard, goes to `onTyped` with the row's modifiers
 * applied. Text an input method composes stays here, shown through `onComposing`, until it is
 * committed; only then does it go to `onTyped`, as on Desktop.
 */
public final class KeyInputView: UIView, UITextInput {
  /** What each key typed, for the terminal to send. */
  public var onTyped: ((Typed) -> Void)?
  /** The files picked to attach with the key row's Attach button, together, in the order picked,
   * and whether any picked with them could not be read. */
  public var onAttach: (([Attachment], Bool) -> Void)?
  /** The words of the key row's Attach button and its menu. */
  public var attachText = AttachText() {
    didSet { row.attachText = attachText }
  }
  /** Whether a tap now raises the keyboard. */
  public var takesTap: () -> Bool = { true }
  /** Told as the view takes the keys, with true, and as it lets them go. */
  public var onFocus: ((Bool) -> Void)?
  /** The text an input method is composing and its caret, each time they change; `nil` once it
   * is committed or dropped. */
  public var onComposing: ((Composing?) -> Void)?
  /** Where the terminal's cursor is, in the view's coordinates, for the input method's
   * candidates. */
  public var cursorRect: () -> CGRect = { .zero }
  /** Whether it takes taps and keeps the keyboard. The keyboard goes down when it stops. */
  public var active = true {
    didSet {
      tap.isEnabled = active
      if !active { _ = resignFirstResponder() }
    }
  }

  private let keys = KeyInput()
  // A key of the row commits what is being composed first, as tapping away from a text field does.
  private lazy var row = KeyRow(keys: keys) { [weak self] typed in
    self?.commitComposing()
    self?.send(typed)
  } hide: {
    [weak self] in _ = self?.resignFirstResponder()
  } pick: { [weak self] source in
    self?.pickAttachments(from: source)
  }
  /** What an input method is composing, with its selection, in UTF-16 units of the text. */
  private var composing: (text: String, selection: NSRange)?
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

  /** Shows the picker for `source` over the screen this view is on. */
  private func pickAttachments(from source: AttachmentSource) {
    commitComposing()
    var responder: UIResponder? = self
    while let next = responder, !(next is UIViewController) { responder = next.next }
    guard var presenter = responder as? UIViewController else { return }
    while let presented = presenter.presentedViewController { presenter = presented }
    // The keyboard goes down under the picker, and comes back once it closes.
    let typing = isFirstResponder
    let picker = AttachmentPicker(
      closed: { [weak self] in
        guard let self, typing, active, window != nil else { return }
        raise()
      },
      picked: { [weak self] attachments, unreadable in
        self?.onAttach?(attachments, unreadable)
      })
    presenter.present(picker.controller(for: source), animated: true)
  }

  // VoiceOver's activation raises the keyboard as a tap does.
  public override func accessibilityActivate() -> Bool {
    guard active, !isFirstResponder || row.window == nil else { return false }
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
    guard active else { return }
    // The keyboard the system took down while this view kept the keys, as a tap on the
    // keyboard's dictation button can, comes back.
    if isFirstResponder {
      if row.window == nil { reloadInputViews() }
      return
    }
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
    commitComposing()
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

  // Text that replaces what is being composed is its commit; other text is typed.
  public func insertText(_ text: String) {
    guard composing != nil else { return send(keys.typeText(text: text)) }
    compose(nil)
    if !text.isEmpty { send(keys.commit(text: text)) }
  }

  public func deleteBackward() {
    guard case let (text, selection)? = composing else { return send(keys.press(key: .backspace)) }
    let characters = text as NSString
    let range =
      selection.length > 0 || selection.location == 0
      ? selection
      : characters.rangeOfComposedCharacterSequence(at: selection.location - 1)
    let rest = characters.replacingCharacters(in: range, with: "")
    compose(rest.isEmpty ? nil : (rest, NSRange(location: range.location, length: 0)))
  }

  // MARK: Composing

  /** Shows `next` as what is being composed, or nothing. */
  private func compose(_ next: (text: String, selection: NSRange)?) {
    composing = next
    onComposing?(next.map { Composing(text: $0.text, caret: $0.selection.upperBound) })
  }

  /**
   * Sends what is being composed as committed, as when the keys go elsewhere, and tells the
   * keyboard, which otherwise goes on composing it.
   */
  private func commitComposing() {
    guard let text = composing?.text else { return }
    inputDelegate?.textWillChange(self)
    inputDelegate?.selectionWillChange(self)
    compose(nil)
    inputDelegate?.selectionDidChange(self)
    inputDelegate?.textDidChange(self)
    send(keys.commit(text: text))
  }

  // The text an input method marks replaces what it marked before, and stays here.
  public func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
    let text = markedText ?? ""
    guard !text.isEmpty else { return compose(nil) }
    compose((text, clamped(selectedRange, in: text)))
  }

  public func unmarkText() {
    guard let text = composing?.text else { return }
    compose(nil)
    send(keys.commit(text: text))
  }

  /** The document the input method sees: only what it is composing. */
  private var document: String { composing?.text ?? "" }

  private func clamped(_ range: NSRange, in text: String) -> NSRange {
    let length = (text as NSString).length
    let start = min(max(0, range.location), length)
    return NSRange(location: start, length: min(max(0, range.length), length - start))
  }

  public var markedTextRange: UITextRange? {
    composing.map { ComposingRange(NSRange(location: 0, length: ($0.text as NSString).length)) }
  }
  public var markedTextStyle: [NSAttributedString.Key: Any]?

  public var selectedTextRange: UITextRange? {
    get { ComposingRange(composing?.selection ?? NSRange(location: 0, length: 0)) }
    set {
      guard let range = newValue as? ComposingRange, let text = composing?.text else { return }
      compose((text, clamped(range.range, in: text)))
    }
  }

  public weak var inputDelegate: UITextInputDelegate?
  public lazy var tokenizer: UITextInputTokenizer = UITextInputStringTokenizer(textInput: self)
  public var textInputView: UIView { self }

  public var beginningOfDocument: UITextPosition { ComposingPosition(0) }
  public var endOfDocument: UITextPosition { ComposingPosition((document as NSString).length) }

  public func text(in range: UITextRange) -> String? {
    guard let range = range as? ComposingRange else { return nil }
    return (document as NSString).substring(with: clamped(range.range, in: document))
  }

  // Dictation and the keyboard's replacements: within what is being composed they compose, and
  // with nothing composed they type.
  public func replace(_ range: UITextRange, withText text: String) {
    guard let current = composing?.text, let range = range as? ComposingRange else {
      return insertText(text)
    }
    let replaced = clamped(range.range, in: current)
    let next = (current as NSString).replacingCharacters(in: replaced, with: text)
    let caret = NSRange(location: replaced.location + (text as NSString).length, length: 0)
    compose(next.isEmpty ? nil : (next, caret))
  }

  public func textRange(from fromPosition: UITextPosition, to toPosition: UITextPosition)
    -> UITextRange?
  {
    guard let from = fromPosition as? ComposingPosition, let to = toPosition as? ComposingPosition
    else { return nil }
    let start = min(from.offset, to.offset)
    return ComposingRange(NSRange(location: start, length: abs(to.offset - from.offset)))
  }

  public func position(from position: UITextPosition, offset: Int) -> UITextPosition? {
    guard let position = position as? ComposingPosition else { return nil }
    let next = position.offset + offset
    return next < 0 || next > (document as NSString).length ? nil : ComposingPosition(next)
  }

  public func position(
    from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int
  ) -> UITextPosition? {
    switch direction {
    case .left, .up: self.position(from: position, offset: -offset)
    default: self.position(from: position, offset: offset)
    }
  }

  public func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult {
    let a = (position as? ComposingPosition)?.offset ?? 0
    let b = (other as? ComposingPosition)?.offset ?? 0
    return a < b ? .orderedAscending : a > b ? .orderedDescending : .orderedSame
  }

  public func offset(from: UITextPosition, to toPosition: UITextPosition) -> Int {
    ((toPosition as? ComposingPosition)?.offset ?? 0) - ((from as? ComposingPosition)?.offset ?? 0)
  }

  public func position(within range: UITextRange, farthestIn direction: UITextLayoutDirection)
    -> UITextPosition?
  {
    direction == .left || direction == .up ? range.start : range.end
  }

  public func characterRange(
    byExtending position: UITextPosition, in direction: UITextLayoutDirection
  ) -> UITextRange? {
    guard let next = self.position(from: position, in: direction, offset: 1) else { return nil }
    return textRange(from: position, to: next)
  }

  public func baseWritingDirection(
    for position: UITextPosition, in direction: UITextStorageDirection
  ) -> NSWritingDirection { .natural }

  public func setBaseWritingDirection(
    _ writingDirection: NSWritingDirection, for range: UITextRange
  ) {}

  // The input method's candidates show by the terminal's cursor, where the composed text shows.
  public func firstRect(for range: UITextRange) -> CGRect { cursorRect() }
  public func caretRect(for position: UITextPosition) -> CGRect { cursorRect() }
  public func selectionRects(for range: UITextRange) -> [UITextSelectionRect] { [] }
  public func closestPosition(to point: CGPoint) -> UITextPosition? { endOfDocument }
  public func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
    range.end
  }
  public func characterRange(at point: CGPoint) -> UITextRange? { nil }

  // MARK: A hardware keyboard

  // Command-V pastes, as in any text field, without asking first.
  public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    action == #selector(paste(_:)) ? UIPasteboard.general.hasStrings : false
  }

  public override func paste(_ sender: Any?) {
    guard let text = UIPasteboard.general.string, !text.isEmpty else { return }
    commitComposing()
    send(keys.paste(text: text))
  }

  /**
   * The keys the system keyboard has no text for, and characters typed with Control, which this
   * view sends itself and repeats while held. Other keys type through `insertText`, so the
   * system's layouts and Option's characters still work, and Command keeps its shortcuts.
   */
  public override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    observe(event)
    // While an input method composes, Return, Delete, the arrows and Escape are its own.
    if composing != nil { return super.pressesBegan(presses, with: event) }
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
  /**
   * Whether what is typed is a password, as at a prompt that hides it. The system's keyboard then
   * stands in for another app's, which never sees it, and it changes while it is up.
   */
  public var isSecureTextEntry = false {
    didSet { if isSecureTextEntry != oldValue, isFirstResponder { reloadInputViews() } }
  }
}

/** What an input method is composing, and where its caret is in it, in UTF-16 units. */
public struct Composing: Equatable {
  public let text: String
  public let caret: Int
}

/** A place in what is being composed, in UTF-16 units. */
private final class ComposingPosition: UITextPosition {
  let offset: Int

  init(_ offset: Int) {
    self.offset = offset
  }
}

private final class ComposingRange: UITextRange {
  let range: NSRange

  init(_ range: NSRange) {
    self.range = range
  }

  override var start: UITextPosition { ComposingPosition(range.location) }
  override var end: UITextPosition { ComposingPosition(range.upperBound) }
  override var isEmpty: Bool { range.length == 0 }
}
