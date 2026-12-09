import Libspaceterm
import UIKit
import UniformTypeIdentifiers

/**
 * The row over the system keyboard: the round glass Attach button, the keys in a glass capsule
 * that scrolls, then the stick and Hide Keyboard in a capsule of their own. Each key is sent
 * through `keys`, which holds the modifiers between keys, and what it types goes to `send`.
 * Attach opens a menu of where to pick files from, and the choice goes to `pick`.
 */
final class KeyRow: UIView, UIInputViewAudioFeedback, UIScrollViewDelegate {
  /** The capsules' height, as the pill bar's, and the space between them. */
  private static let height: CGFloat = 48
  private static let gap: CGFloat = 10
  /** The row's space from the screen's sides and from the keyboard under it. */
  private static let side: CGFloat = 8
  private static let below: CGFloat = 8
  /** The space around each key's fill: from the capsule's top, bottom and ends, and between two
   * keys. */
  static let inset: CGFloat = 3
  /** In the stick's and Hide Keyboard's capsule, the space at each end and between the two. */
  private static let pad: CGFloat = 16
  /** How much the lens swells over Hide Keyboard while pressed. Less than the stick's, so it
   * stops short of the ball. */
  private static let hideSwell: CGFloat = 1.16
  /** An end with keys past it fades over this width. */
  private static let fade: CGFloat = 12
  /** Two taps on a modifier this close together lock it, as two taps on Shift do. */
  private static let doubleTap: TimeInterval = 0.35
  /** A held Delete repeats after `repeatDelay`, then every `repeatEvery`, as the keyboard's does.
   * Until then a scroll can still take the touch, and Delete goes when let go. */
  private static let repeatDelay: TimeInterval = 0.4
  private static let repeatEvery: TimeInterval = 1.0 / 12

  private let keys: KeyInput
  private let send: (Typed) -> Void
  /** The stick's and Hide Keyboard's capsule, which the stick's lens lifts out of when touched. */
  private let controls = UIVisualEffectView(effect: UIGlassEffect())
  private let hide = UIButton(configuration: .plain())
  // The symbol is wide: at this size it draws as wide as the pill bar's 20-point symbols, and
  // semibold keeps its lines as thick as theirs.
  private let hideImage = UIImage(
    systemName: "keyboard.chevron.compact.down",
    withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold))
  /** The round button at the row's start, as the pill bar's round buttons. */
  private let attach = UIButton(configuration: .glass())
  private let pick: (AttachmentSource) -> Void
  /** The words of Attach and of its menu's choices. */
  var attachText = AttachText() {
    didSet { attachMenu() }
  }
  private let glass = UIVisualEffectView(effect: UIGlassEffect())
  /** The capsule's inside, which cuts the keys to the capsule and fades its ends. */
  private let pane = UIView()
  private let edges = CAGradientLayer()
  private let scroll = KeyScroll()
  private let stick = Stick()
  /** Over Hide Keyboard, for the lens that lifts out of the capsule while it is pressed. */
  private let hideSpot = UIView()
  private lazy var hideLift = Lift(in: hideSpot)
  private var hidePressed = false
  private let lifted = UIImpactFeedbackGenerator(style: .soft)
  private var buttons: [KeyButton] = []
  /** When each modifier was last turned on by a tap, for a second tap that locks it. */
  private var turnedOn: [Modifier: TimeInterval] = [:]
  /** The next repeat of a held key, and the hold its repeats go through once it has repeated. */
  private var repeater: Timer?
  private var repeating: Hold?
  /** The stick's hold while it is pushed, which keeps the modifiers its first arrow took. */
  private var pushing: Hold?
  /** Counts the times the row left the screen, so a paste that loaded after does not go. */
  private var shown = 0

  init(
    keys: KeyInput, send: @escaping (Typed) -> Void, hide onHide: @escaping () -> Void,
    pick: @escaping (AttachmentSource) -> Void
  ) {
    self.keys = keys
    self.send = send
    self.pick = pick
    super.init(frame: CGRect(x: 0, y: 0, width: 0, height: Self.height + Self.below))
    autoresizingMask = .flexibleHeight
    // The keys keep the row's height, so their names stop growing where they would not fit.
    maximumContentSizeCategory = .extraExtraLarge

    var look = UIButton.Configuration.plain()
    look.image = hideImage
    look.contentInsets = .zero
    look.baseForegroundColor = .label
    hide.configuration = look
    hide.accessibilityLabel = "Hide keyboard"
    hide.addAction(
      UIAction { _ in
        UIDevice.current.playInputClick()
        onHide()
      }, for: .primaryActionTriggered)
    // Pressed, it lifts a lens as the stick does.
    hide.configurationUpdateHandler = { [weak self] button in self?.pressHide(button.isHighlighted) }

    var attachLook = UIButton.Configuration.glass()
    attachLook.image = UIImage(systemName: "paperclip")
    attachLook.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(
      pointSize: 20, weight: .medium, scale: .medium)
    attachLook.cornerStyle = .capsule
    attachLook.contentInsets = .zero
    attachLook.baseForegroundColor = .label
    attach.configuration = attachLook
    attach.showsMenuAsPrimaryAction = true
    // The choices keep their order wherever the menu opens, as the row sits low on the screen.
    attach.preferredMenuElementOrder = .fixed
    attachMenu()

    controls.cornerConfiguration = .capsule()
    glass.cornerConfiguration = .capsule()
    pane.clipsToBounds = true
    pane.cornerConfiguration = .capsule()
    edges.startPoint = CGPoint(x: 0, y: 0.5)
    edges.endPoint = CGPoint(x: 1, y: 0.5)
    pane.layer.mask = edges
    scroll.showsHorizontalScrollIndicator = false
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.scrollsToTop = false
    scroll.alwaysBounceHorizontal = true
    scroll.delaysContentTouches = false
    scroll.delegate = self
    scroll.accessibilityContainerType = .semanticGroup

    // Text only, from the paste control, which pastes without asking first.
    pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.plainText.identifier])
    for key in RowKey.all {
      let button = KeyButton(key: key)
      button.pasteTarget = self
      button.addAction(UIAction { [weak self] _ in self?.pressed(key) }, for: .touchUpInside)
      if case .modifier(let modifier, _) = key {
        // VoiceOver's double tap is one activation, so locking has actions of its own.
        button.accessibilityCustomActions = [
          UIAccessibilityCustomAction(name: "Lock") { [weak self] _ in
            guard let self else { return false }
            self.show(self.keys.doubleTap(modifier: modifier))
            return true
          },
          UIAccessibilityCustomAction(name: "Turn off") { [weak self] _ in
            guard let self, self.keys.latches()[modifier] != .off else { return false }
            // A tap turns a modifier that is on or locked off.
            self.show(self.keys.tap(modifier: modifier))
            return true
          },
        ]
      }
      if case .key(let held, _, _) = key, held == .backspace {
        button.addAction(UIAction { [weak self] _ in self?.hold(held) }, for: .touchDown)
        button.addAction(
          UIAction { [weak self] _ in self?.letGo() }, for: [.touchUpOutside, .touchCancel])
      }
      buttons.append(button)
      scroll.addSubview(button)
    }

    stick.onPush = { [weak self] key in
      guard let self else { return }
      UIDevice.current.playInputClick()
      let hold = self.pushing ?? self.keys.beginHold()
      self.pushing = hold
      self.send(hold.send(key: key))
    }
    stick.onLetGo = { [weak self] pushed in
      guard let self else { return }
      self.pushing = nil
      if pushed { self.show(self.keys.latches()) }
    }
    stick.onArrow = { [weak self] key in
      guard let self else { return }
      self.send(self.keys.press(key: key))
      self.show(self.keys.latches())
    }

    addSubview(attach)
    addSubview(glass)
    glass.contentView.addSubview(pane)
    pane.addSubview(scroll)
    addSubview(controls)
    controls.contentView.addSubview(hide)
    // Over the capsule, so the lenses lift out of it and over its neighbors, and the ball over
    // Hide Keyboard's lens.
    hideSpot.isUserInteractionEnabled = false
    addSubview(hideSpot)
    addSubview(stick)
    stick.capsule = controls
    hideLift.capsule = controls
    if let hideImage {
      stick.symbols = [(hideImage, hide)]
      hideLift.symbols = [(hideImage, hide)]
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func paste(itemProviders: [NSItemProvider]) {
    guard let provider = itemProviders.first(where: { $0.canLoadObject(ofClass: NSString.self) })
    else { return }
    UIDevice.current.playInputClick()
    let shown = self.shown
    _ = provider.loadObject(ofClass: NSString.self) { [weak self] text, _ in
      guard let text = text as? String, !text.isEmpty else { return }
      DispatchQueue.main.async {
        // Not if the keyboard went down while the clipboard loaded, even if it came back since.
        guard let self, self.shown == shown, self.window != nil else { return }
        self.send(self.keys.paste(text: text))
      }
    }
  }

  private func attachMenu() {
    attach.accessibilityLabel = attachText.attach
    attach.menu = UIMenu(children: [
      UIAction(title: attachText.chooseFiles, image: UIImage(systemName: "folder")) {
        [weak self] _ in self?.pick(.files)
      },
      UIAction(title: attachText.photoLibrary, image: UIImage(systemName: "photo.on.rectangle")) {
        [weak self] _ in self?.pick(.photos)
      },
    ])
  }

  /** The system keyboard's clicks play for the row's keys too, as the person has them set. */
  var enableInputClicksWhenVisible: Bool { true }

  override var intrinsicContentSize: CGSize {
    CGSize(width: UIView.noIntrinsicMetric, height: Self.height + Self.below)
  }

  /** The modifiers as they are now, after the last key or tap. */
  func show(_ latches: Latches) {
    for button in buttons {
      guard case .modifier(let modifier, _) = button.key else { continue }
      button.latch = latches[modifier]
    }
  }

  private func pressHide(_ down: Bool) {
    guard down != hidePressed else { return }
    hidePressed = down
    if down { lifted.impactOccurred(intensity: 0.6) }
    hideLift.lift(down) { self.placeHideLens() }
  }

  /** Hide Keyboard's lens, lifted while it is pressed. */
  private func placeHideLens() {
    let outline = hideLift.outline
    outline.bounds = hideSpot.bounds
    outline.center = CGPoint(x: hideSpot.bounds.midX, y: hideSpot.bounds.midY)
    outline.transform =
      hidePressed ? CGAffineTransform(scaleX: Self.hideSwell, y: Self.hideSwell) : .identity
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil {
      shown += 1
      pushing = nil
      hidePressed = false
      hideLift.land()
      letGo()
    }
  }

  /** A key that repeats was touched: it repeats if still held after a moment. */
  private func hold(_ key: Key) {
    letGo()
    schedule(key, after: Self.repeatDelay)
  }

  private func schedule(_ key: Key, after interval: TimeInterval) {
    let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
      guard let self else { return }
      let hold = self.repeating ?? self.keys.beginHold()
      self.repeating = hold
      UIDevice.current.playInputClick()
      self.send(hold.send(key: key))
      self.schedule(key, after: Self.repeatEvery)
    }
    RunLoop.main.add(timer, forMode: .common)
    repeater = timer
  }

  /** Ends a held key's repeats. True if it had repeated, and then its modifiers turn off. */
  @discardableResult
  private func letGo() -> Bool {
    repeater?.invalidate()
    repeater = nil
    guard repeating != nil else { return false }
    repeating = nil
    show(keys.latches())
    return true
  }

  private func pressed(_ key: RowKey) {
    // A held Delete that repeated has been sent already.
    if case .key(.backspace, _, _) = key, letGo() { return }
    UIDevice.current.playInputClick()
    switch key {
    case .key(let key, _, _):
      send(keys.press(key: key))
    case .text(let text, _):
      send(keys.typeText(text: text))
    case .paste:
      // The paste control pastes through `paste(itemProviders:)`.
      break
    case .modifier(let modifier, _):
      let now = CACurrentMediaTime()
      let second = keys.latches()[modifier] == .on
        && now - (turnedOn[modifier] ?? -.infinity) < Self.doubleTap
      let latches = second ? keys.doubleTap(modifier: modifier) : keys.tap(modifier: modifier)
      turnedOn[modifier] = latches[modifier] == .on ? now : nil
      show(latches)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let size = Self.height
    let width = bounds.width
    // The round button, the keys, then one capsule of the stick and Hide Keyboard at the edge. Inside
    // it, the stick has room to swell when touched without leaving the screen.
    // The ball and the symbol sit `pad` from the capsule's ends and from each other.
    let pad = Self.pad
    let ball = Stick.ball
    let symbol = ceil(hideImage?.size.width ?? size / 2)
    let span = 3 * pad + ball + symbol
    controls.frame = CGRect(x: width - Self.side - span, y: 0, width: span, height: size)
    // Each takes the touches on its own side of the ball's edge.
    hide.frame = CGRect(x: pad + ball, y: 0, width: span - pad - ball, height: size)
    stick.frame = CGRect(x: controls.frame.minX + pad + ball / 2 - size / 2, y: 0, width: size, height: size)
    stick.touchArea = CGRect(x: 0, y: 0, width: size / 2 + ball / 2, height: size)
    hideSpot.frame = CGRect(
      x: controls.frame.minX + hide.frame.midX - size / 2, y: 0, width: size, height: size)
    hideLift.reserve(size * (Self.hideSwell - 1) / 2, in: hideSpot)
    UIView.performWithoutAnimation { placeHideLens() }
    attach.frame = CGRect(x: Self.side, y: 0, width: size, height: size)
    let keysStart = attach.frame.maxX + Self.gap
    glass.frame = CGRect(x: keysStart, y: 0, width: max(0, controls.frame.minX - Self.gap - keysStart), height: size)
    pane.frame = glass.contentView.bounds
    scroll.frame = pane.bounds
    var x = Self.inset
    for button in buttons {
      // A key takes the capsule's full height, so a touch anywhere above or below its fill
      // lands on it.
      let fit = button.fittingWidth(fill: size - 2 * Self.inset)
      button.frame = CGRect(x: x, y: 0, width: fit, height: size)
      x += fit + Self.inset
    }
    scroll.contentSize = CGSize(width: x, height: size)
    edges.frame = pane.bounds
    fadeEnds()
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    fadeEnds()
  }

  /** Each end fades while there are keys past it. */
  private func fadeEnds() {
    let width = max(pane.bounds.width, 1)
    let edge = Self.fade / width
    let past = scroll.contentSize.width - scroll.bounds.width
    let start: CGFloat = scroll.contentOffset.x > 0.5 ? 0 : 1
    let end: CGFloat = scroll.contentOffset.x < past - 0.5 ? 0 : 1
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    edges.colors = [start, 1, 1, end].map { UIColor.black.withAlphaComponent($0).cgColor }
    edges.locations = [0, edge, 1 - edge, 1].map { NSNumber(value: Double($0)) }
    CATransaction.commit()
  }
}

/** A key in the row: a key that is not a character, a character, or a modifier. */
enum RowKey {
  /** The key, the SF Symbol on it, and its name for assistive technologies. */
  case key(Key, String, String)
  /** The character, and its name for assistive technologies. */
  case text(String, String)
  case modifier(Modifier, String)
  /** Types what is on the clipboard. */
  case paste

  /** The row's keys in order, each a symbol or the character it types, named as Apple names
   * them. */
  static let all: [RowKey] = [
    .key(.escape, "escape", "Escape"),
    .modifier(.control, "Control"),
    .modifier(.option, "Option"),
    .modifier(.shift, "Shift"),
    .key(.tab, "arrow.right.to.line", "Tab"),
    .text("~", "Tilde"),
    .text("|", "Pipe"),
    .text("/", "Slash"),
    .text("-", "Hyphen"),
    .key(.backspace, "delete.left", "Delete"),
    .paste,
  ]
}

extension Latches {
  subscript(modifier: Modifier) -> Latch {
    switch modifier {
    case .control: control
    case .option: option
    case .shift: shift
    }
  }
}

/** The keys' row, whose keys take a touch at once and give it up to a scroll. */
private final class KeyScroll: UIScrollView {
  override func touchesShouldCancel(in view: UIView) -> Bool { true }
}

/**
 * One key: its symbol or character over a round fill in its middle. The fill is a faint tint of
 * the symbol's color while the key is pressed, and a stronger one while its modifier is on: seen,
 * but quiet.
 */
private final class KeyButton: UIControl {
  /** A character that does not fit its fill has this much room either side. */
  private static let pad: CGFloat = 8

  let key: RowKey
  var latch = Latch.off {
    didSet {
      guard latch != oldValue else { return }
      if case .modifier(.shift, _) = key { symbol.image = shiftImage }
      accessibilityValue = latch == .locked ? "Locked" : nil
      lockBar.alpha = latch == .locked ? 1 : 0
      paint()
    }
  }

  /** Where the paste control sends what it pastes. */
  weak var pasteTarget: UIPasteConfigurationSupporting? {
    didSet { paste?.target = pasteTarget }
  }

  private let fill = UIView()
  private var paste: UIPasteControl?
  private let name = UILabel()
  private let symbol = UIImageView()
  /** Under a locked modifier's symbol, as under Caps Lock's arrow, so locked reads apart from on. */
  private let lockBar = UIView()

  init(key: RowKey) {
    self.key = key
    super.init(frame: .zero)
    fill.isUserInteractionEnabled = false
    fill.cornerConfiguration = .capsule()
    fill.alpha = 0
    addSubview(fill)
    isAccessibilityElement = true
    accessibilityTraits = .keyboardKey
    switch key {
    case .key(_, let name, let label):
      setSymbol(UIImage(systemName: name))
      accessibilityLabel = label
    case .text(let text, let label):
      setName(text)
      accessibilityLabel = label
    case .modifier(let modifier, let label):
      setSymbol(
        modifier == .shift ? shiftImage : UIImage(systemName: modifier == .control ? "control" : "option"))
      accessibilityLabel = label
      lockBar.isUserInteractionEnabled = false
      lockBar.backgroundColor = .label
      lockBar.cornerConfiguration = .capsule()
      lockBar.alpha = 0
      addSubview(lockBar)
    case .paste:
      makePaste()
      isAccessibilityElement = false
      registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (button: KeyButton, _) in
        button.makePaste()
      }
    }
  }

  /**
   * The system's paste control, which pastes without asking each time as reading the clipboard
   * would. It draws its own symbol and press, and its own background, which it makes at least
   * half opaque. So the background is opaque and the capsule's color, and the control blends into
   * it. It takes its colors only when made, so it is made again when the appearance changes.
   */
  private func makePaste() {
    let dark = traitCollection.userInterfaceStyle == .dark
    var look = UIPasteControl.Configuration()
    look.displayMode = .iconOnly
    look.cornerStyle = .capsule
    look.baseForegroundColor = dark ? .white : .black
    look.baseBackgroundColor = UIColor(white: dark ? 55 / 255 : 249 / 255, alpha: 1)
    paste?.removeFromSuperview()
    let control = UIPasteControl(configuration: look)
    control.target = pasteTarget
    control.frame = bounds
    addSubview(control)
    paste = control
  }

  private func setSymbol(_ image: UIImage?) {
    symbol.image = image
    symbol.preferredSymbolConfiguration = UIImage.SymbolConfiguration(
      font: UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: 18, weight: .medium)))
    symbol.adjustsImageSizeForAccessibilityContentSizeCategory = true
    symbol.contentMode = .center
    symbol.tintColor = .label
    addSubview(symbol)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  private var shiftImage: UIImage? {
    UIImage(systemName: latch == .off ? "shift" : "shift.fill")
  }

  private func setName(_ text: String) {
    name.text = text
    // A size up from the symbols: the characters are thin, and at the symbols' size look smaller.
    name.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: 20, weight: .medium))
    name.adjustsFontForContentSizeCategory = true
    name.textColor = .label
    name.textAlignment = .center
    addSubview(name)
  }

  /** As wide as a fill `fill` points tall, or wider for a character that needs it. */
  func fittingWidth(fill: CGFloat) -> CGFloat {
    guard case .text = key else { return fill }
    return max(fill, ceil(name.intrinsicContentSize.width) + 2 * Self.pad)
  }

  override var isHighlighted: Bool {
    didSet { paint() }
  }

  private func paint() {
    let on = latch != .off
    accessibilityTraits = on ? [.keyboardKey, .selected] : .keyboardKey
    UIView.animate(withDuration: isHighlighted ? 0 : 0.2) {
      self.fill.backgroundColor = Self.tint(on ? 0.22 : 0.12)
      self.fill.alpha = on || self.isHighlighted ? 1 : 0
    }
  }

  /** The symbol's color, `share` as strong in the dark and half that in the light, where a
   * dark tint shows more. */
  private static func tint(_ share: CGFloat) -> UIColor {
    UIColor { traits in
      UIColor.label.resolvedColor(with: traits)
        .withAlphaComponent(traits.userInterfaceStyle == .dark ? share : share / 2)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // As tall as the key's room in the capsule, `inset` from its top and bottom.
    let round = bounds.height - 2 * KeyRow.inset
    fill.frame = CGRect(x: 0, y: KeyRow.inset, width: bounds.width, height: round)
    name.frame = bounds
    symbol.frame = bounds
    paste?.frame = fill.frame
    let under = (symbol.image?.size.height ?? 0) / 2 + 4
    lockBar.frame = CGRect(x: bounds.midX - 5, y: bounds.midY + under, width: 10, height: 2.5)
  }
}
