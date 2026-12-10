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

  private static let height: CGFloat = 44
  private let glass = UIVisualEffectView(effect: UIGlassEffect())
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
  /** Whether the close button dismisses a failure Try Again cannot mend, rather than cancelling. */
  private var dismisses = false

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
    warning.isAccessibilityElement = false
    label.font = Self.font(.semibold)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = .label
    label.numberOfLines = 2
    // The words take the room, so the percentage and Cancel stay put as the phase changes.
    label.setContentHuggingPriority(.defaultLow, for: .horizontal)
    percent.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(
      for: .monospacedDigitSystemFont(ofSize: Self.textSize, weight: .regular))
    percent.adjustsFontForContentSizeCategory = true
    // Over glass, secondary text reads too faintly.
    percent.textColor = .label
    percent.setContentHuggingPriority(.required, for: .horizontal)
    percent.setContentCompressionResistancePriority(.required, for: .horizontal)
    percent.isAccessibilityElement = false

    var retryLook = UIButton.Configuration.plain()
    retryLook.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 8, bottom: 6, trailing: 8)
    retryLook.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
      var attributes = $0
      attributes.font = Self.font(.semibold)
      return attributes
    }
    retry.configuration = retryLook
    retry.setContentHuggingPriority(.required, for: .horizontal)
    retry.setContentCompressionResistancePriority(.required, for: .horizontal)
    retry.addAction(UIAction { [weak self] _ in self?.onRetry?() }, for: .primaryActionTriggered)

    // The circled cross a search field clears with, as wide as the ring at the other end.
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
        if dismisses { onDismiss?() } else { onCancel?() }
      }, for: .primaryActionTriggered)

    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 10
    row.translatesAutoresizingMaskIntoConstraints = false
    for view in [ring, warning, label, percent, retry, cancel] as [UIView] {
      row.addArrangedSubview(view)
    }
    row.setCustomSpacing(4, after: percent)
    row.setCustomSpacing(0, after: retry)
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
      row.leadingAnchor.constraint(equalTo: glass.contentView.leadingAnchor, constant: 14),
      row.trailingAnchor.constraint(equalTo: glass.contentView.trailingAnchor, constant: -6),
      ring.widthAnchor.constraint(equalToConstant: 20),
      ring.heightAnchor.constraint(equalToConstant: 20),
      cancel.widthAnchor.constraint(equalToConstant: 32),
      cancel.heightAnchor.constraint(equalToConstant: 32),
    ])

    // VoiceOver reads what it is doing, then its buttons.
    label.isAccessibilityElement = true
    label.accessibilityTraits = .updatesFrequently
    accessibilityElements = [label, cancel]
  }

  /** Cancel takes touches across the capsule's height, as large as a button's least target. */
  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    if shown, !cancel.isHidden {
      let target = convert(cancel.bounds, from: cancel).insetBy(
        dx: -(Self.target - cancel.bounds.width) / 2, dy: -(Self.target - cancel.bounds.height) / 2)
      if target.contains(point) { return cancel }
    }
    return super.hitTest(point, with: event)
  }

  /** The least side of a target a finger hits. */
  private static let target: CGFloat = 44

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** Shows `status`, or leaves without it. */
  func show(_ status: UploadStatus?) {
    guard let status else {
      toldFailure = nil
      present(false)
      return
    }
    retry.configuration?.title = text.tryAgain
    let failure: UploadFailure?
    switch status.phase {
    case .preparing:
      failure = nil
      label.text = text.preparing
      percent.text = nil
    case .uploading:
      failure = nil
      label.text = text.uploading.replacingOccurrences(of: "{size}", with: Self.size(status.total))
      percent.text = Self.percent(status.fraction)
    case .failed(let why):
      failure = why
      label.text = message(why)
    }
    let failing = failure != nil
    ring.isHidden = failing
    warning.isHidden = !failing
    percent.isHidden = failing || percent.text == nil
    // A file that could not be read cannot be tried again: the person picks again.
    retry.isHidden = !failing || !status.retryable
    dismisses = failing && !status.retryable
    cancel.accessibilityLabel = dismisses ? text.dismiss : text.cancel
    accessibilityElements = retry.isHidden ? [label, cancel] : [label, retry, cancel]
    ring.set(fraction: status.fraction, animated: shown)
    label.accessibilityValue = failing ? nil : percent.text
    if let failure, failure != toldFailure {
      failed.notificationOccurred(.error)
      UIAccessibility.post(notification: .announcement, argument: label.text)
    }
    toldFailure = failure
    present(true)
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
      withDuration: show ? 0.45 : 0.3, delay: 0, usingSpringWithDamping: show ? 0.8 : 1,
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
