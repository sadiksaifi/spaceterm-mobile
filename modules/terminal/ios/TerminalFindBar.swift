import Libspaceterm
import UIKit

/**
 * Terminal Find's bar, which floats over the terminal's lines above the keyboard or the bar under
 * them: Close Find, the query with what it found, and Find Previous and Find Next. Return finds
 * the next match, as on Desktop.
 */
final class TerminalFindBar: UIView, UITextFieldDelegate {
  static let height: CGFloat = 44
  private static let gap: CGFloat = 8
  /** The space from the field's ends to what is inside it. */
  private static let pad: CGFloat = 14

  /** The query, each time the person changes it. */
  var onQuery: ((String) -> Void)?
  var onStep: ((FindStep) -> Void)?
  var onClose: (() -> Void)?

  let field = UITextField()
  private let close = UIButton(configuration: .glass())
  private let capsule = UIVisualEffectView(effect: UIGlassEffect())
  private let icon = UIImageView(
    image: UIImage(
      systemName: "magnifyingglass",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .medium)))
  private let results = UILabel()
  private let clear = UIButton(configuration: .plain())
  private let steps = UIVisualEffectView(effect: UIGlassEffect())
  private let findPrevious = UIButton(configuration: .plain())
  private let findNext = UIButton(configuration: .plain())

  override init(frame: CGRect) {
    super.init(frame: frame)
    accessibilityLabel = "Terminal Find"
    accessibilityContainerType = .semanticGroup

    var closeLook = UIButton.Configuration.glass()
    closeLook.image = UIImage(systemName: "xmark")
    closeLook.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(
      pointSize: 17, weight: .medium)
    closeLook.cornerStyle = .capsule
    closeLook.contentInsets = .zero
    closeLook.baseForegroundColor = .label
    close.configuration = closeLook
    close.accessibilityLabel = "Close Find"
    close.addAction(UIAction { [weak self] _ in self?.onClose?() }, for: .primaryActionTriggered)

    capsule.cornerConfiguration = .capsule()
    icon.tintColor = .secondaryLabel
    icon.contentMode = .center
    field.font = .preferredFont(forTextStyle: .body)
    field.adjustsFontForContentSizeCategory = true
    field.textColor = .label
    field.placeholder = "Find"
    field.accessibilityLabel = "Terminal Find"
    field.returnKeyType = .search
    field.autocapitalizationType = .none
    field.autocorrectionType = .no
    field.spellCheckingType = .no
    field.smartQuotesType = .no
    field.smartDashesType = .no
    field.smartInsertDeleteType = .no
    field.delegate = self
    field.addAction(
      UIAction { [weak self] _ in self?.changed() }, for: .editingChanged)
    results.font = .preferredFont(forTextStyle: .subheadline)
    results.adjustsFontForContentSizeCategory = true
    results.textColor = .secondaryLabel
    results.font = results.font.withMonospacedDigits()
    results.accessibilityLabel = "Terminal Find results"
    var clearLook = UIButton.Configuration.plain()
    clearLook.image = UIImage(systemName: "xmark.circle.fill")
    clearLook.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(
      pointSize: 17, weight: .regular)
    clearLook.contentInsets = .zero
    clearLook.baseForegroundColor = .tertiaryLabel
    clear.configuration = clearLook
    clear.accessibilityLabel = "Clear text"
    clear.addAction(
      UIAction { [weak self] _ in
        self?.field.text = ""
        self?.changed()
      }, for: .primaryActionTriggered)
    for view in [icon, field, results, clear] as [UIView] {
      capsule.contentView.addSubview(view)
    }

    steps.cornerConfiguration = .capsule()
    for (button, symbol, label, step) in [
      (findPrevious, "chevron.up", "Find Previous", FindStep.previous),
      (findNext, "chevron.down", "Find Next", FindStep.next),
    ] {
      var look = UIButton.Configuration.plain()
      look.image = UIImage(systemName: symbol)
      look.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(
        pointSize: 17, weight: .semibold)
      look.contentInsets = .zero
      look.baseForegroundColor = .label
      button.configuration = look
      button.accessibilityLabel = label
      button.addAction(
        UIAction { [weak self] _ in self?.onStep?(step) }, for: .primaryActionTriggered)
      steps.contentView.addSubview(button)
    }

    for view in [close, capsule, steps] as [UIView] {
      addSubview(view)
    }
    show(nil)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /** The query, empty while there is none. */
  var query: String { field.text ?? "" }

  /** Starts over with no query, as Find opens. */
  func reset() {
    field.text = ""
    show(nil)
  }

  /** Shows what the terminal found for the query, `nil` while it has yet to say. */
  func show(_ find: TerminalFind?) {
    let found = find.map { find -> String in
      if find.matches == 0 { return "No matches" }
      if let current = find.current { return "\(current) of \(find.matches)" }
      return find.matches == 1 ? "1 match" : "\(find.matches) matches"
    }
    let text = query.isEmpty ? nil : found
    if results.text != text {
      results.text = text
      setNeedsLayout()
    }
    results.isHidden = text == nil
    clear.isHidden = query.isEmpty
    let any = (find?.matches ?? 0) > 0 && !query.isEmpty
    findPrevious.isEnabled = any
    findNext.isEnabled = any
  }

  private func changed() {
    clear.isHidden = query.isEmpty
    onQuery?(query)
    setNeedsLayout()
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    if !query.isEmpty { onStep?(.next) }
    // The keyboard stays, for the next step.
    return false
  }

  // A hardware keyboard steps and closes as Desktop's keys do.
  override var keyCommands: [UIKeyCommand]? {
    [
      UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(closeKey)),
      UIKeyCommand(input: "g", modifierFlags: .command, action: #selector(nextKey)),
      UIKeyCommand(input: "g", modifierFlags: [.command, .shift], action: #selector(previousKey)),
    ]
  }

  @objc private func closeKey() { onClose?() }
  @objc private func nextKey() { onStep?(.next) }
  @objc private func previousKey() { onStep?(.previous) }

  // A touch on the bar is the bar's, never the terminal's: no scroll, swipe or Selection begins.
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    recognizer.view?.isDescendant(of: self) ?? false
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let size = Self.height
    let gap = Self.gap
    close.frame = CGRect(x: 0, y: 0, width: size, height: size)
    steps.frame = CGRect(x: bounds.width - size * 2, y: 0, width: size * 2, height: size)
    findPrevious.frame = CGRect(x: 0, y: 0, width: size, height: size)
    findNext.frame = CGRect(x: size, y: 0, width: size, height: size)
    capsule.frame = CGRect(
      x: close.frame.maxX + gap, y: 0, width: max(0, steps.frame.minX - gap * 2 - size),
      height: size)
    let inside = capsule.contentView.bounds
    let pad = Self.pad
    let iconSize = icon.intrinsicContentSize.width
    icon.frame = CGRect(x: pad, y: 0, width: iconSize, height: size)
    var end = inside.width - pad
    if !clear.isHidden {
      clear.frame = CGRect(x: end - 20, y: (size - 20) / 2, width: 20, height: 20)
      end = clear.frame.minX - gap
    }
    if !results.isHidden {
      let width = ceil(results.intrinsicContentSize.width)
      results.frame = CGRect(x: end - width, y: 0, width: width, height: size)
      end = results.frame.minX - gap
    }
    let start = icon.frame.maxX + gap
    field.frame = CGRect(x: start, y: 0, width: max(0, end - start), height: size)
  }
}

extension UIFont {
  /** This font with digits of one width, so a count does not shift as it changes. */
  fileprivate func withMonospacedDigits() -> UIFont {
    let features: [UIFontDescriptor.FeatureKey: Int] = [
      .type: kNumberSpacingType, .selector: kMonospacedNumbersSelector,
    ]
    let descriptor = fontDescriptor.addingAttributes([.featureSettings: [features]])
    return UIFont(descriptor: descriptor, size: 0)
  }
}
