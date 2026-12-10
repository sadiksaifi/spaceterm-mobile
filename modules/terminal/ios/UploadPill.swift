import CoreText
import Libspaceterm
import UIKit

/**
 * The upload of attached files, in a glass capsule under the header: a ring that fills with the
 * share done, what it is doing and how much, and Cancel. A failed upload says why, with Try Again
 * and Cancel. It shows only while `UploadStatus` says so, and comes and goes with a spring.
 */
final class UploadPill: UIView {
  var text = UploadText()
  var onCancel: (() -> Void)?
  /** Clears a failure Try Again cannot mend, leaving the rest of the upload. */
  var onDismiss: (() -> Void)?
  var onRetry: (() -> Void)?
  /** Whether it shows now. */
  private(set) var shown = false
  /** The widest it may grow, which its words wrap within. */
  var widest: CGFloat = 0 {
    didSet { if widest != oldValue { setNeedsLayout() } }
  }

  private static let height: CGFloat = 44
  private let glass: UIVisualEffectView = {
    // Glass that answers a finger as the system's own controls do.
    let effect = UIGlassEffect()
    effect.isInteractive = true
    return UIVisualEffectView(effect: effect)
  }()
  private let row = UIStackView()
  private let ring = ProgressRing()
  private let warning = UIImageView(
    image: UIImage(
      systemName: "exclamationmark.circle.fill",
      withConfiguration: UIImage.SymbolConfiguration(textStyle: .subheadline, scale: .large)))
  private let label = UILabel()
  private let percent = UILabel()
  private let retry = UIButton(configuration: .plain())
  private let cancel = UIButton(configuration: .plain())
  private let failed = UINotificationFeedbackGenerator()
  /** The failure last shown, so it is told once. */
  private var toldFailure: UploadFailure?
  /** What the capsule says, which `layoutSubviews` breaks into the label's lines. */
  private var words = ""
  /** Whether the close button dismisses a failure Try Again cannot mend, rather than cancelling. */
  private var dismisses = false
  /** When Cancel was tapped, until the upload tells it ended. */
  private var cancelledAt: Date?
  /** How long the capsule stays away after Cancel for the upload to tell it ended. */
  private static let cancelWait: TimeInterval = 2

  override init(frame: CGRect) {
    super.init(frame: frame)
    alpha = 0
    isHidden = true
    // Larger sizes would push its words out of a capsule one line of the header tall.
    maximumContentSizeCategory = .accessibilityMedium
    glass.cornerConfiguration = .capsule()
    glass.translatesAutoresizingMaskIntoConstraints = false
    addSubview(glass)

    warning.tintColor = .systemRed
    warning.preferredSymbolConfiguration = UIImage.SymbolConfiguration(
      textStyle: .subheadline, scale: .large)
    warning.setContentHuggingPriority(.required, for: .horizontal)
    warning.setContentCompressionResistancePriority(.required, for: .horizontal)
    warning.contentMode = .center
    warning.isAccessibilityElement = false
    label.font = Self.font(.semibold)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = .label
    // A third line only at the largest text sizes, rather than cutting off why it failed.
    label.numberOfLines = 3
    percent.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(
      for: .monospacedDigitSystemFont(ofSize: Self.textSize, weight: .regular))
    percent.adjustsFontForContentSizeCategory = true
    // Over glass, secondary text reads too faintly.
    percent.textColor = .label
    percent.setContentHuggingPriority(.required, for: .horizontal)
    percent.setContentCompressionResistancePriority(.required, for: .horizontal)
    percent.isAccessibilityElement = false

    var retryLook = UIButton.Configuration.plain()
    // Its words sit a gap from what is beside them, as every part does; `hitTest` gives it its room.
    retryLook.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0)
    retryLook.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
      var attributes = $0
      attributes.font = Self.font(.semibold)
      return attributes
    }
    retry.configuration = retryLook
    retry.setContentHuggingPriority(.required, for: .horizontal)
    retry.setContentCompressionResistancePriority(.required, for: .horizontal)
    retry.addAction(UIAction { [weak self] _ in self?.onRetry?() }, for: .primaryActionTriggered)

    // The circled cross a search field clears with, as tall as the ring at the other end.
    var cancelLook = UIButton.Configuration.plain()
    cancelLook.image = UIImage(
      systemName: "xmark.circle.fill",
      withConfiguration: UIImage.SymbolConfiguration(pointSize: 15.5, weight: .regular))
    cancelLook.baseForegroundColor = .secondaryLabel
    cancelLook.contentInsets = .zero
    cancel.configuration = cancelLook
    cancel.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        if dismisses {
          onDismiss?()
        } else {
          // It leaves as the finger lifts, not once the upload has told it ended.
          cancelledAt = Date()
          present(false)
          onCancel?()
        }
      }, for: .primaryActionTriggered)

    row.axis = .horizontal
    row.alignment = .center
    row.spacing = Self.gap
    row.translatesAutoresizingMaskIntoConstraints = false
    for view in [ring, warning, label, percent, retry, cancel] as [UIView] {
      row.addArrangedSubview(view)
    }
    // A part leaving folds away inside the capsule rather than spilling past its end.
    for part in [warning, retry, glass.contentView] as [UIView] {
      part.clipsToBounds = true
    }
    // Its words and share keep their place as the capsule grows or shrinks around them, rather
    // than showing cut off until it has room for them.
    label.contentMode = .left
    percent.contentMode = .left
    glass.contentView.addSubview(row)

    NSLayoutConstraint.activate([
      glass.topAnchor.constraint(equalTo: topAnchor),
      glass.bottomAnchor.constraint(equalTo: bottomAnchor),
      glass.leadingAnchor.constraint(equalTo: leadingAnchor),
      glass.trailingAnchor.constraint(equalTo: trailingAnchor),
      glass.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.height),
      row.topAnchor.constraint(greaterThanOrEqualTo: glass.contentView.topAnchor, constant: 6),
      row.bottomAnchor.constraint(lessThanOrEqualTo: glass.contentView.bottomAnchor, constant: -6),
      row.centerYAnchor.constraint(equalTo: glass.contentView.centerYAnchor),
      row.leadingAnchor.constraint(equalTo: glass.contentView.leadingAnchor, constant: Self.leading),
      row.trailingAnchor.constraint(
        equalTo: glass.contentView.trailingAnchor, constant: -Self.trailing),
      ring.heightAnchor.constraint(equalToConstant: 20),
      // As wide as the circles they draw, not the symbols' images around them, so the gaps reach
      // them.
      cancel.widthAnchor.constraint(equalToConstant: 20),
    ])
    // The row folds a hidden part to nothing, which a width it must keep would fight.
    for part in [ring, warning] as [UIView] {
      let width = part.widthAnchor.constraint(equalToConstant: 20)
      width.priority = .required - 1
      width.isActive = true
    }

    // VoiceOver reads what it is doing, then its buttons.
    label.isAccessibilityElement = true
    label.accessibilityTraits = .updatesFrequently
    accessibilityElements = [label, retry, cancel]
  }

  override func layoutSubviews() {
    // Words that wrap are broken into lines here, each as wide as its words: a label left to wrap
    // them measures the space it breaks a line at, which leaves a gap after the words.
    if widest > 0 {
      let wrap = max(0, widest - Self.insets - besideLabel())
      let (lines, longest) = Self.lines(words, font: label.font, within: wrap)
      let shown = lines.joined(separator: "\n")
      if label.text != shown { label.text = shown }
      // A point over, so the label never breaks a line it is given whole.
      let width = min(wrap, longest.rounded(.up) + 1)
      if label.preferredMaxLayoutWidth != width { label.preferredMaxLayoutWidth = width }
    }
    super.layoutSubviews()
  }

  /** `words` broken into the lines that fit `within`, and the widest of them, without spaces. */
  private static func lines(_ words: String, font: UIFont, within: CGFloat) -> ([String], CGFloat) {
    let text = NSAttributedString(string: words, attributes: [.font: font])
    let setter = CTFramesetterCreateWithAttributedString(text)
    let path = CGPath(rect: CGRect(x: 0, y: 0, width: within, height: 10_000), transform: nil)
    let frame = CTFramesetterCreateFrame(setter, CFRange(location: 0, length: 0), path, nil)
    guard let found = CTFrameGetLines(frame) as? [CTLine] else { return ([words], 0) }
    let all = words as NSString
    var lines: [String] = []
    var longest: CGFloat = 0
    for line in found {
      let range = CTLineGetStringRange(line)
      lines.append(
        all.substring(with: NSRange(location: range.location, length: range.length))
          .trimmingCharacters(in: .whitespacesAndNewlines))
      let width = CTLineGetTypographicBounds(line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line)
      longest = max(longest, CGFloat(width))
    }
    return (lines, longest)
  }

  /** The room in the row the words do not take: the other parts that show and the gaps. */
  private func besideLabel() -> CGFloat {
    let parts = row.arrangedSubviews.filter { !$0.isHidden }
    var width: CGFloat = 0
    for (index, part) in parts.enumerated() {
      if part !== label {
        width += part.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize).width
      }
      if index < parts.count - 1 {
        let custom = row.customSpacing(after: part)
        width += custom == UIStackView.spacingUseDefault ? row.spacing : custom
      }
    }
    return width
  }

  /** The space between each part the capsule shows, and between the capsule's ends and them. */
  private static let gap: CGFloat = 14
  /** The row's insets from the capsule's ends. */
  private static let leading = gap
  private static let trailing = gap
  private static var insets: CGFloat { leading + trailing }

  /**
   * Cancel takes the capsule's end, from what is before it, and Try Again the room beside it up to
   * the middle of the gap between them, each across the capsule's height and a little past its
   * edge, so neither needs a precise finger.
   */
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if shown, let parent = superview {
      // Where the capsule and its buttons show now, which while it morphs is not yet where they
      // are going, in its parent's coordinates.
      let at = convert(point, to: parent)
      let capsule = onScreen(self)
      let height = capsule.insetBy(dx: 0, dy: -Self.slop)
      let retrying = !retry.isHidden
      if !cancel.isHidden {
        let start = onScreen(cancel).minX - (retrying ? Self.gap / 2 : Self.gap)
        let target = CGRect(
          x: start, y: height.minY, width: capsule.maxX + Self.slop - start, height: height.height)
        if target.contains(at) { return cancel }
      }
      if retrying {
        let frame = onScreen(retry)
        let target = CGRect(
          x: frame.minX - Self.gap, y: height.minY, width: frame.width + Self.gap * 1.5,
          height: height.height)
        if target.contains(at) { return retry }
      }
      if capsule.contains(at) { return super.hitTest(point, with: event) ?? self }
    }
    return super.hitTest(point, with: event)
  }

  /** Where `view`, this or a part of it, shows on screen now, in the parent's coordinates. */
  private func onScreen(_ view: UIView) -> CGRect {
    guard let parent = superview?.layer else { return .null }
    // Both from what shows, or both from where they are going, as the two cannot be mixed.
    if let shows = view.layer.presentation(), let parent = parent.presentation() {
      return shows.convert(shows.bounds, to: parent)
    }
    return view.layer.convert(view.layer.bounds, to: parent)
  }

  /** How far past the capsule's edge its buttons still take a touch. */
  private static let slop: CGFloat = 10

  // A touch on the capsule is the capsule's, never the terminal's: no scroll, swipe or Selection
  // begins under it.
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    recognizer.view?.isDescendant(of: self) ?? false
  }


  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** Shows `status`, or leaves without it. */
  func show(_ status: UploadStatus?) {
    guard let status else {
      toldFailure = nil
      cancelledAt = nil
      present(false)
      return
    }
    // What the upload told before Cancel reached it does not bring the capsule back, unless the
    // upload goes on long after.
    if let cancelledAt, Date().timeIntervalSince(cancelledAt) < Self.cancelWait { return }
    cancelledAt = nil
    retry.configuration?.title = text.tryAgain
    let failure: UploadFailure?
    let words: String
    let share: String?
    switch status.phase {
    case .preparing:
      failure = nil
      words = text.preparing
      share = nil
    case .uploading:
      failure = nil
      words = text.uploading.replacingOccurrences(of: "{size}", with: Self.size(status.total))
      share = Self.percent(status.fraction)
    case .failed(let why):
      failure = why
      words = message(why)
      share = nil
    }
    let failing = failure != nil
    // A failure Try Again cannot mend is dismissed alone; Cancel would end the rest of the upload.
    dismisses = failing && !status.retryable
    cancel.accessibilityLabel = dismisses ? text.dismiss : text.cancel
    // The row's parts other than the words, and whether each shows in this state.
    let parts: [(UIView, Bool)] = [
      (ring, !failing), (warning, failing), (percent, !failing && share != nil),
      // A file that could not be read cannot be tried again: the person picks again.
      (retry, failing && status.retryable),
    ]
    // A capsule already showing morphs to its new size: what leaves fades first, the glass
    // springs to fit, and what arrives fades in as it settles.
    if shown, !UIAccessibility.isReduceMotionEnabled {
      morph(to: words, share: share, parts: parts)
    } else {
      self.words = words
      label.text = words
      label.accessibilityLabel = words
      setNeedsLayout()
      label.alpha = 1
      percent.text = share
      for (part, shows) in parts {
        Self.show(part, shows)
        part.alpha = shows ? 1 : 0
      }
    }
    ring.set(fraction: status.fraction, animated: shown)
    label.accessibilityValue = failing ? nil : percent.text
    if let failure, failure != toldFailure {
      failed.notificationOccurred(.error)
      UIAccessibility.post(notification: .announcement, argument: words)
    }
    toldFailure = failure
    present(true)
  }

  private func morph(to words: String, share: String?, parts: [(UIView, Bool)]) {
    let leaving = parts.filter { !$0.1 && !$0.0.isHidden }.map(\.0)
    let arriving = parts.filter { $0.1 && $0.0.isHidden }.map(\.0)
    // The old words stay as a picture that fades, as the new ones would show cut off while the
    // capsule grows to fit them.
    var ghost: UIView?
    if words != self.words, let picture = label.snapshotView(afterScreenUpdates: false) {
      picture.frame = label.convert(label.bounds, to: glass.contentView)
      glass.contentView.addSubview(picture)
      ghost = picture
      label.alpha = 0
    }
    self.words = words
    label.text = words
    // VoiceOver reads the words whole, not the lines `layoutSubviews` breaks them into.
    label.accessibilityLabel = words
    percent.text = share
    let options: UIView.AnimationOptions = [.beginFromCurrentState, .allowUserInteraction]
    UIView.animate(withDuration: 0.12, delay: 0, options: options) {
      for part in leaving { part.alpha = 0 }
      ghost?.alpha = 0
    } completion: { _ in
      ghost?.removeFromSuperview()
    }
    setNeedsLayout()
    UIView.animate(springDuration: 0.45, bounce: 0.15, options: options) {
      for (part, shows) in parts { Self.show(part, shows) }
      self.layoutIfNeeded()
      self.superview?.layoutIfNeeded()
    }
    // From where they are, not where they were showing, as the words were just hidden.
    UIView.animate(withDuration: 0.2, delay: 0.18, options: .allowUserInteraction) {
      for part in arriving { part.alpha = 1 }
      self.label.alpha = 1
    }
  }

  /** Shows or hides a part of the row, which the row makes or takes back room for. */
  private static func show(_ part: UIView, _ shows: Bool) {
    // A stack view counts each hide in an animation, so a part is hidden only once.
    if part.isHidden == shows { part.isHidden = !shows }
  }

  private func present(_ show: Bool) {
    guard show != shown else { return }
    shown = show
    let still = UIAccessibility.isReduceMotionEnabled
    let away = still ? .identity : CGAffineTransform(translationX: 0, y: -12).scaledBy(x: 0.9, y: 0.9)
    if show {
      isHidden = false
      transform = away
      layoutIfNeeded()
    }
    UIView.animate(
      withDuration: show ? 0.45 : 0.2, delay: 0, usingSpringWithDamping: show ? 0.8 : 1,
      initialSpringVelocity: 0, options: [.beginFromCurrentState, .allowUserInteraction]
    ) {
      self.alpha = show ? 1 : 0
      self.transform = show ? .identity : away
    } completion: { _ in
      if !self.shown { self.isHidden = true }
    }
  }

  private func message(_ failure: UploadFailure) -> String {
    switch failure {
    case .insufficientSpace: text.insufficientSpace
    case .notPermitted: text.notPermitted
    case .inUse: text.inUse
    case .damaged: text.damaged
    case .unreadable: text.unreadable
    case .connectionLost: text.connectionLost
    case .unsupported: text.unsupported
    case .failed: text.failed
    }
  }

  /** Subheadline's size at the default text size, which the fonts scale from. */
  private static let textSize: CGFloat = 15

  private static func font(_ weight: UIFont.Weight) -> UIFont {
    UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: textSize, weight: weight))
  }

  private static func size(_ bytes: UInt64) -> String {
    ByteCountFormatter.string(fromByteCount: Int64(clamping: bytes), countStyle: .file)
  }

  /** The whole share done, which reaches 100 only once every byte is there, as its paths wait. */
  private static func percent(_ fraction: Double) -> String {
    let whole = fraction >= 1 ? 100 : min(99, (fraction * 100).rounded(.down))
    return (whole / 100).formatted(.percent.precision(.fractionLength(0)))
  }
}

/** A ring that fills clockwise from the top with a share, over a faint track. */
private final class ProgressRing: UIView {
  private let track = CAShapeLayer()
  private let fill = CAShapeLayer()
  private static let line: CGFloat = 2.5

  override init(frame: CGRect) {
    super.init(frame: frame)
    for shape in [track, fill] {
      shape.fillColor = nil
      shape.lineWidth = Self.line
      shape.lineCap = .round
      layer.addSublayer(shape)
    }
    fill.strokeEnd = 0
    isAccessibilityElement = false
    colors()
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (ring: ProgressRing, _) in
      ring.colors()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func tintColorDidChange() {
    super.tintColorDidChange()
    colors()
  }

  private func colors() {
    track.strokeColor = UIColor.tertiaryLabel.resolvedColor(with: traitCollection).cgColor
    fill.strokeColor = tintColor.resolvedColor(with: traitCollection).cgColor
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let radius = (min(bounds.width, bounds.height) - Self.line) / 2
    let path = UIBezierPath(
      arcCenter: CGPoint(x: bounds.midX, y: bounds.midY), radius: radius,
      startAngle: -.pi / 2, endAngle: 3 * .pi / 2, clockwise: true
    ).cgPath
    for shape in [track, fill] {
      shape.frame = bounds
      shape.path = path
    }
  }

  func set(fraction: Double, animated: Bool) {
    let end = CGFloat(max(0, min(1, fraction)))
    // A share that went back, as a phase that starts over, jumps rather than unwinds.
    let move = animated && end >= fill.strokeEnd
    CATransaction.begin()
    CATransaction.setDisableActions(!move)
    CATransaction.setAnimationDuration(0.25)
    fill.strokeEnd = end
    CATransaction.commit()
  }
}
