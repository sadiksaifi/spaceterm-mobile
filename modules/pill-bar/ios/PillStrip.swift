import SwiftUI
import UIKit

/**
 * The pills as the system's tab bar, so the highlight is the system's own: a touch and hold lifts
 * it into the lens that magnifies and bends what it passes over, as in the system's apps. The tab
 * bar cannot scroll, so a row too wide for the capsule sits in a scroll view, and a finger holding
 * the lens near either side scrolls the row toward that side.
 */
struct PillStrip: UIViewRepresentable {
  var pills: [Pill]
  var selected: String
  var onSelect: (String) -> Void
  var onReselect: (String) -> Void

  func makeUIView(context: Context) -> StripView { StripView() }

  func updateUIView(_ view: StripView, context: Context) {
    view.onSelect = onSelect
    view.onReselect = onReselect
    view.show(pills.map { StripView.Item(key: $0.key, name: $0.name) }, selected: selected)
  }
}

final class StripView: UIView, UITabBarDelegate, UIGestureRecognizerDelegate {
  struct Item: Equatable {
    var key: String
    var name: String
  }

  /** The capsule's height, which the tab bar draws its glass to. */
  static let height: CGFloat = 48
  /** How far the tab bar's glass sits inside its frame at each side, and above its bottom. The tab
   * bar lays itself out this way on iOS 26, which has no API to change it. */
  private static let side: CGFloat = 21
  private static let below: CGFloat = 21
  /** The space around a name in its tab, and around the tabs in the glass. */
  private static let padding: CGFloat = 44
  private static let inset: CGFloat = 4
  /** How far the lens stands past the capsule at its top and bottom. */
  private static let overhang: CGFloat = 12
  /** How much of the pills beside the widest pill shows at rest, on each side of it. */
  private static let peek: CGFloat = 44
  /** Near this distance from either side of the capsule, a held lens scrolls the row. */
  private static let edge: CGFloat = 44
  /** How fast the row scrolls with the finger at the capsule's side, in points a second. */
  private static let speed: CGFloat = 520

  var onSelect: (String) -> Void = { _ in }
  var onReselect: (String) -> Void = { _ in }

  private let window_ = UIView()
  private let scroll = UIScrollView()
  private let bar = UITabBar()
  private let touch = Touch()
  private let edges = CAShapeLayer()
  private var link: CADisplayLink?
  /** The row coasting after a swipe. */
  private var glide: CADisplayLink?
  /** The row's offset when the touch came down. */
  private var grabbed: CGFloat = 0

  private var items: [Item] = []
  /** The pill the bar highlights: the selection, or a pill a tap or the lens picked since. */
  private var lit = ""
  private var selected = ""
  /** The titles the bar shows, cut to fit. */
  private var titles: [String] = []
  /** Whether the row has been scrolled to the highlight once it laid out. */
  private var placed = false
  /** Whether the row scrolls the highlight into view once it lays out, and with what motion. */
  private var recenter: Bool?
  /** Whether the touch now came down on the highlighted tab, so it moves the lens. */
  private var holding = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    addSubview(window_)
    window_.addSubview(scroll)
    scroll.addSubview(bar)
    scroll.showsHorizontalScrollIndicator = false
    scroll.showsVerticalScrollIndicator = false
    scroll.clipsToBounds = false
    scroll.alwaysBounceHorizontal = false
    // A touch reaches the tabs at once, so the lens lifts without waiting to see if the row scrolls.
    scroll.delaysContentTouches = false
    scroll.contentInsetAdjustmentBehavior = .never
    // The row's own drag is the strip's touch, which can tell a drag of the lens from a swipe.
    scroll.panGestureRecognizer.isEnabled = false
    bar.delegate = self
    bar.clipsToBounds = false
    touch.delegate = self
    touch.delaysTouchesEnded = false
    touch.changed = { [weak self] in self?.touchChanged() }
    bar.addGestureRecognizer(touch)
    edges.fillColor = UIColor.black.cgColor
    // The names take the text size, so a new size lays them out again.
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (self: Self, _) in
      self.titles = []
      self.setNeedsLayout()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** A swipe on the row scrolls it or moves the lens, so the system's swipe back from anywhere on
   * the screen leaves the row alone. The swipe from the screen's edge stays the system's. */
  override func didMoveToWindow() {
    super.didMoveToWindow()
    var responder: UIResponder? = self
    while let next = responder?.next {
      if let navigation = (next as? UIViewController)?.navigationController {
        navigation.interactiveContentPopGestureRecognizer?.require(toFail: touch)
        return
      }
      responder = next
    }
  }

  func show(_ next: [Item], selected next_: String) {
    let changed = next != items
    let was = lit
    items = next
    if next_ != selected || !items.contains(where: { $0.key == lit }) {
      selected = next_
      lit = next_
    }
    guard changed || lit != was || !placed else { return }
    if changed { titles = [] }
    highlight()
    // The highlight stays in view when it moves and when other pills change around it, once the
    // row has laid out with them.
    recenter = placed
    setNeedsLayout()
  }

  // MARK: Layout

  /** The names' font: the body style, growing no further than the bar's height allows. */
  private var font: UIFont {
    let size = min(traitCollection.preferredContentSizeCategory, .extraExtraExtraLarge)
    return UIFont.preferredFont(
      forTextStyle: .body, compatibleWith: UITraitCollection(preferredContentSizeCategory: size))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let width = bounds.width
    guard width > 0 else { return }
    window_.frame = bounds
    scroll.frame = window_.bounds
    let font = font
    // The widest a pill grows: the row less a peek of a pill on each side, never under half of it.
    let widest = items.count > 1 ? max(width - 2 * Self.peek, width / 2) : width
    let longest = max(widest - Self.padding - 2 * Self.inset, 1)
    let names = items.map { Self.cut($0.name, to: longest, font: font) }
    if names != titles {
      setItems(names, font: font)
      titles = names
    }
    // The tabs share the capsule when each name fits; otherwise each takes its name and the row
    // scrolls.
    let needed =
      names.reduce(0) { $0 + ceil(($1 as NSString).size(withAttributes: [.font: font]).width) }
      + CGFloat(names.count) * Self.padding + 2 * Self.inset
    let row = max(width, needed)
    let height = Self.height
    bar.frame = CGRect(
      x: -Self.side, y: 0, width: row + 2 * Self.side, height: height + Self.below)
    scroll.contentSize = CGSize(width: row, height: height)
    scroll.isScrollEnabled = row > width + 0.5
    if !scroll.isScrollEnabled { scroll.contentOffset = .zero }
    clip(scrolls: scroll.isScrollEnabled)
    if let animated = recenter, bar.window != nil {
      bar.layoutIfNeeded()
      recenter = nil
      center(animated: animated && placed)
      placed = true
    }
  }

  /** A scrolling row is cut to the capsule at its ends, and only there, so the lens still stands
   * past the capsule above and below. A row that fits is not cut at all. */
  private func clip(scrolls: Bool) {
    guard scrolls else {
      window_.layer.mask = nil
      return
    }
    let size = window_.bounds.size
    let radius = size.height / 2
    let path = UIBezierPath(roundedRect: window_.bounds, cornerRadius: radius)
    path.append(
      UIBezierPath(
        rect: CGRect(
          x: radius, y: -Self.overhang, width: max(size.width - 2 * radius, 0),
          height: size.height + 2 * Self.overhang)))
    edges.frame = window_.bounds
    edges.path = path.cgPath
    window_.layer.mask = edges
  }

  private func setItems(_ names: [String], font: UIFont) {
    let appearance = UITabBarAppearance()
    appearance.configureWithDefaultBackground()
    // The tab bar leaves room for an icon above a title; these have none, so the title moves up to
    // the middle.
    let lift = -(Self.height - 2 * Self.inset - font.lineHeight) / 2
    for layout in [
      appearance.stackedLayoutAppearance, appearance.inlineLayoutAppearance,
      appearance.compactInlineLayoutAppearance,
    ] {
      layout.normal.titleTextAttributes = [.font: font, .foregroundColor: UIColor.secondaryLabel]
      layout.selected.titleTextAttributes = [.font: font, .foregroundColor: UIColor.label]
      layout.normal.titlePositionAdjustment = UIOffset(horizontal: 0, vertical: lift)
      layout.selected.titlePositionAdjustment = UIOffset(horizontal: 0, vertical: lift)
    }
    bar.standardAppearance = appearance
    bar.items = names.enumerated().map { index, name in
      let item = UITabBarItem(title: name, image: nil, tag: index)
      item.accessibilityLabel = items[index].name
      return item
    }
    highlight()
  }

  /** `name`, cut short with an ellipsis where it is wider than `width`. */
  private static func cut(_ name: String, to width: CGFloat, font: UIFont) -> String {
    let attributes: [NSAttributedString.Key: Any] = [.font: font]
    guard (name as NSString).size(withAttributes: attributes).width > width else { return name }
    var low = 0
    var high = name.count
    while low < high {
      let mid = (low + high + 1) / 2
      let cut = String(name.prefix(mid)) + "…"
      if (cut as NSString).size(withAttributes: attributes).width <= width {
        low = mid
      } else {
        high = mid - 1
      }
    }
    return String(name.prefix(low)).trimmingCharacters(in: .whitespaces) + "…"
  }

  private func highlight() {
    guard let index = items.firstIndex(where: { $0.key == lit }), let all = bar.items,
      index < all.count
    else { return }
    if bar.selectedItem !== all[index] { bar.selectedItem = all[index] }
  }

  // MARK: The tabs' places

  /**
   * Each tab's frame in the row, in the order of the pills. The tab bar has no API for them, so
   * they are read from its views: the tabs are the views of one kind under one parent, as many as
   * the pills, and the parent that draws them unhighlighted is the one that is not named for the
   * selection. Empty when the tab bar draws its tabs some other way.
   */
  private var tabs: [CGRect] {
    var groups: [ObjectIdentifier: [UIView]] = [:]
    func walk(_ view: UIView) {
      for child in view.subviews {
        if String(describing: type(of: child)).contains("TabButton"), let parent = child.superview,
          !String(describing: type(of: parent)).contains("Selected")
        {
          groups[ObjectIdentifier(parent), default: []].append(child)
        } else {
          walk(child)
        }
      }
    }
    walk(bar)
    guard let group = groups.values.first(where: { $0.count == items.count }) else { return [] }
    return group.map { $0.convert($0.bounds, to: scroll) }.sorted { $0.minX < $1.minX }
  }

  private func center(animated: Bool) {
    guard scroll.isScrollEnabled, let index = items.firstIndex(where: { $0.key == lit }) else {
      return
    }
    let frames = tabs
    guard index < frames.count else { return }
    let most = max(scroll.contentSize.width - scroll.bounds.width, 0)
    let x = min(max(frames[index].midX - scroll.bounds.width / 2, 0), most)
    scroll.setContentOffset(CGPoint(x: x, y: 0), animated: animated)
  }

  // MARK: Touch

  func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
    guard item.tag < items.count else { return }
    pick(items[item.tag].key)
  }

  /** Picks the pill `key`. Picking the highlighted pill reselects it once it is the selection; on
   * a pill picked a moment ago, which the selection has yet to follow, it is nothing. */
  private func pick(_ key: String) {
    if key == lit {
      if key == selected { onReselect(key) }
      return
    }
    lit = key
    highlight()
    onSelect(key)
    DispatchQueue.main.async { [weak self] in self?.center(animated: true) }
  }

  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    // The touch watches every touch on the bar while the tab bar handles it; once it scrolls the
    // row, it takes the touch alone.
    touch.state == .possible
  }

  private func touchChanged() {
    switch touch.state {
    case .possible where touch.began:
      glide?.invalidate()
      glide = nil
      let point = touch.start
      let frames = tabs
      let index = items.firstIndex { $0.key == lit }
      let start = bar.convert(point, to: scroll)
      holding = index.map { $0 < frames.count && frames[$0].contains(start) } ?? false
      touch.scrolls = !holding && scroll.isScrollEnabled
      // The tab bar moves the lens with a drag from any tab. A row that scrolls keeps that for the
      // highlighted tab, so a drag from another tab scrolls the row, and a tap on it picks it.
      if touch.scrolls {
        for recognizer in bar.gestureRecognizers ?? [] where recognizer !== touch {
          recognizer.isEnabled = false
        }
      }
      if holding && scroll.isScrollEnabled && link == nil {
        let link = CADisplayLink(target: self, selector: #selector(push))
        link.add(to: .main, forMode: .common)
        self.link = link
      }
      grabbed = scroll.contentOffset.x
    case .began, .changed:
      scroll.contentOffset.x = clamped(grabbed - touch.travel)
    case .ended:
      settle(throwing: -touch.velocity)
      end()
    case .failed where touch.tapped && touch.scrolls:
      // The tab bar's own recognizers sat this touch out, so the tap is read here.
      tap(at: touch.start)
      end()
    default:
      if touch.point == nil { end() }
    }
  }

  private func end() {
    holding = false
    stopPushing()
    for recognizer in bar.gestureRecognizers ?? [] { recognizer.isEnabled = true }
  }

  private func tap(at point: CGPoint) {
    let start = bar.convert(point, to: scroll)
    let frames = tabs
    guard
      let index = frames.indices.min(by: {
        abs(frames[$0].midX - start.x) < abs(frames[$1].midX - start.x)
      }), index < items.count
    else { return }
    pick(items[index].key)
  }

  private func clamped(_ x: CGFloat) -> CGFloat {
    min(max(x, 0), max(scroll.contentSize.width - scroll.bounds.width, 0))
  }

  /** The row coasts on after a swipe and slows as a scroll view does. */
  private func settle(throwing velocity: CGFloat) {
    var speed = velocity
    let glide = CADisplayLink(target: Glide { [weak self] link in
      guard let self else { return false }
      let elapsed = CGFloat(link.targetTimestamp - link.timestamp)
      speed *= pow(UIScrollView.DecelerationRate.normal.rawValue, elapsed * 1000)
      let next = clamped(scroll.contentOffset.x + speed * elapsed)
      let moved = next != scroll.contentOffset.x
      scroll.contentOffset.x = next
      return moved && abs(speed) > 10
    }, selector: #selector(Glide.step))
    glide.add(to: .main, forMode: .common)
    self.glide = glide
  }

  private func stopPushing() {
    link?.invalidate()
    link = nil
  }

  /**
   * Scrolls the row one frame toward the side the held finger is near: faster the nearer it is.
   * The finger stays still while the row moves under it, so the tab bar is told of the touch again
   * and moves the lens to the tab now under the finger.
   */
  @objc private func push(_ link: CADisplayLink) {
    guard holding, let point = touch.point else {
      stopPushing()
      return
    }
    let x = bar.convert(point, to: self).x
    let width = bounds.width
    let into: CGFloat
    let direction: CGFloat
    if x < Self.edge {
      into = Self.edge - x
      direction = -1
    } else if x > width - Self.edge {
      into = x - (width - Self.edge)
      direction = 1
    } else {
      return
    }
    let step =
      direction * min(max(into / Self.edge, 0.5), 1) * Self.speed
      * CGFloat(link.targetTimestamp - link.timestamp)
    let next = clamped(scroll.contentOffset.x + step)
    guard next != scroll.contentOffset.x else { return }
    scroll.contentOffset.x = next
    touch.resend(to: bar)
  }
}

/** Runs a step each frame for as long as it returns true. */
private final class Glide: NSObject {
  private let run: (CADisplayLink) -> Bool

  init(_ run: @escaping (CADisplayLink) -> Bool) {
    self.run = run
  }

  @objc func step(_ link: CADisplayLink) {
    if !run(link) { link.invalidate() }
  }
}

/**
 * Watches the touches on the tab bar, and scrolls the row with a drag the tab bar is not to take.
 * Until then it takes no touch, so the tab bar handles each as it would without it. It keeps the
 * latest touch, which the strip reads to scroll the row, and passes it on to the tab bar's own
 * recognizers when the row has moved under a finger that stayed still.
 */
private final class Touch: UIGestureRecognizer {
  var changed: () -> Void = {}
  /** Whether a drag of this touch scrolls the row. */
  var scrolls = false
  /** Where the touch came down and where it is, in the tab bar, while one is down. */
  private(set) var start: CGPoint = .zero
  var point: CGPoint? { touches.first.map { $0.location(in: view) } }
  /** Whether the latest change was the touch coming down. */
  private(set) var began = false
  /** Whether the touch lifted without moving `slop` or farther. */
  private(set) var tapped = false
  /** How far the touch has moved sideways, and how fast it moved last, in points a second. */
  var travel: CGFloat { (point?.x ?? start.x) - start.x }
  private(set) var velocity: CGFloat = 0
  private var last: (x: CGFloat, time: TimeInterval)?
  private var touches: Set<UITouch> = []
  private var event: UIEvent?
  private static let slop: CGFloat = 10

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    guard self.touches.isEmpty, let first = touches.first else { return }
    self.touches = touches
    self.event = event
    start = first.location(in: view)
    last = (start.x, first.timestamp)
    velocity = 0
    tapped = false
    began = true
    changed()
    began = false
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    self.touches = touches
    self.event = event
    if let first = touches.first {
      let x = first.location(in: view).x
      if let last, first.timestamp > last.time {
        velocity = (x - last.x) / CGFloat(first.timestamp - last.time)
      }
      last = (x, first.timestamp)
      let moved = first.location(in: view)
      if state == .possible && scrolls && abs(moved.x - start.x) >= Self.slop
        && abs(moved.x - start.x) > abs(moved.y - start.y)
      {
        // From here the drag scrolls the row, so it starts where the finger is now, not with a jump.
        start.x = moved.x
        state = .began
        return changed()
      }
    }
    if state == .began || state == .changed {
      state = .changed
    }
    changed()
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    if let first = touches.first {
      let moved = first.location(in: view)
      tapped = abs(moved.x - start.x) < Self.slop && abs(moved.y - start.y) < Self.slop
      // A finger that stopped before it lifted throws nothing.
      if let last, first.timestamp - last.time > 0.05 { velocity = 0 }
    }
    let scrolling = state == .began || state == .changed
    self.touches = []
    self.event = nil
    if scrolling {
      state = .ended
      changed()
    } else {
      state = .failed
      changed()
    }
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    self.touches = []
    self.event = nil
    tapped = false
    state = state == .possible ? .failed : .cancelled
    changed()
  }

  override func reset() {
    super.reset()
    touches = []
    event = nil
  }

  /** Tells the recognizers of `bar` that track the touch where it is now in their view. */
  func resend(to bar: UIView) {
    guard let event, !touches.isEmpty else { return }
    for recognizer in bar.gestureRecognizers ?? []
    where recognizer !== self && (recognizer.state == .began || recognizer.state == .changed) {
      recognizer.touchesMoved(touches, with: event)
    }
  }
}
