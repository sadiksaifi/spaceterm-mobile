import SwiftUI
import UIKit

/**
 * The pills as the system's tab bar, so the highlight is the system's own: a touch and hold lifts
 * it into the lens that magnifies and bends what it passes over, as in the system's apps. The tab
 * bar cannot scroll, so a row too wide for the capsule sits in a scroll view, and a finger holding
 * the lens near either side scrolls the row toward that side. The strip lies under the buttons
 * beside the capsule and keeps clear of them at rest; while the lens is held it takes their room.
 */
struct PillStrip: UIViewRepresentable {
  var pills: [Pill]
  var selected: String
  /** The room the buttons take at either end at rest. */
  var leading: CGFloat
  var trailing: CGFloat
  var onSelect: (String) -> Void
  var onReselect: (String) -> Void
  /** The lens lifted under a finger, or came to rest. */
  var onHold: (Bool) -> Void

  func makeUIView(context: Context) -> StripView { StripView() }

  func updateUIView(_ view: StripView, context: Context) {
    view.onSelect = onSelect
    view.onReselect = onReselect
    view.onHold = onHold
    view.rooms = StripView.Rooms(leading: leading, trailing: trailing)
    view.show(pills.map { StripView.Item(key: $0.key, name: $0.name) }, selected: selected)
  }
}

final class StripView: UIView, UITabBarDelegate, UIGestureRecognizerDelegate {
  struct Item: Equatable {
    var key: String
    var name: String
  }

  struct Rooms: Equatable {
    var leading: CGFloat = 0
    var trailing: CGFloat = 0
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
  /** How far past the capsule the lifted lens may show, and how far past its own frame it draws. */
  private static let reach: CGFloat = 24
  private static let rim: CGFloat = 3
  /** How much of the pills beside the widest pill shows at rest, on each side of it. */
  private static let peek: CGFloat = 44
  /** Near this distance from either side of the capsule, a held lens scrolls the row. */
  private static let edge: CGFloat = 44
  /** How fast the row scrolls with the finger at the capsule's side, in points a second. */
  private static let speed: CGFloat = 520
  /** The spring the capsule takes and gives back the buttons' room with. */
  private static let response: CGFloat = 0.34
  private static let damping: CGFloat = 0.78
  /** How long the pills must stay unchanged before a change to them is shown, and the longest a
   * change waits, in seconds. */
  private static let quiet: TimeInterval = 0.12
  private static let patience: TimeInterval = 0.3

  var onSelect: (String) -> Void = { _ in }
  var onReselect: (String) -> Void = { _ in }
  var onHold: (Bool) -> Void = { _ in }
  var rooms = Rooms() {
    didSet { if rooms != oldValue { setNeedsLayout() } }
  }

  /** Holds the row and cuts it to the capsule. */
  private let stage = UIView()
  private let scroll = UIScrollView()
  private let bar = UITabBar()
  private let touch = Touch()
  private let edges = CAShapeLayer()
  /** Runs each frame while the lens is held, the capsule changes width, the pick centers, or the
   * row follows the highlight. */
  private var ticker: CADisplayLink?
  /** The row coasting after a swipe. */
  private var glide: CADisplayLink?
  /** The row's offset when the touch came down. */
  private var grabbed: CGFloat = 0

  private var items: [Item] = []
  /** The pill the bar highlights: the selection, or a pill a tap or the lens picked since. */
  private var lit = ""
  private var selected = ""
  /** The titles the bar shows, cut to fit, and the width of the row that shows each whole. */
  private var titles: [String] = []
  /** The pills the tab bar lays out now, which the new ones replace at the next layout. */
  private var laid: [String] = []
  private var natural: CGFloat = 0
  /** Whether every name fits its share of the capsule at rest, so the tabs share the capsule
   * however wide it is, and how wide the strip was when the tabs were last made to. */
  private var shares = false
  private var spread: CGFloat = 0
  /** Whether the row is wider than the capsule, so it scrolls. */
  private var scrolls = false
  /** Whether the row has been scrolled to the highlight once it laid out. */
  private var placed = false
  /** Whether the row scrolls the highlight into view once it lays out, and with what motion. */
  private var recenter: Bool?
  /** Whether the touch now came down on the highlighted tab, so it moves the lens. */
  private var holding = false
  /** How much of the buttons' room the capsule has taken, from 0 at rest to 1, and how fast that
   * changes. */
  private var taken: CGFloat = 0
  private var taking: CGFloat = 0
  /** Whether the row is moving the highlight to the capsule's middle. */
  private var centering = false
  /** The pills and selection yet to be shown, when the first of them came, and what shows them. */
  private var waiting: (items: [Item], selected: String)?
  private var waited: CFTimeInterval = 0
  private var settling: DispatchWorkItem?
  /** Whether the highlight has moved to another pill since the row last laid out. */
  private var departed = false
  /** The row following the highlight to a tab the selection moved to: the row's offset when the
   * highlight left, the highlight's middle in the row at the first frame since, and when it left. */
  private var trip: (from: CGFloat, glass: CGFloat?, since: CFTimeInterval)?
  /** Where the highlight showed in the row a frame ago, while the row follows it. */
  private var seen: CGRect?
  /** Where the finger is in the strip, or was when it lifted, while the tab bar's glass is bent. */
  private var finger: CGFloat?
  /** How far the row is drawn from where it lies, against the tab bar's lean. */
  private var lean: CGFloat = 0
  private weak var lens: UIView?
  private weak var platter: UIView?

  override init(frame: CGRect) {
    super.init(frame: frame)
    addSubview(stage)
    stage.addSubview(scroll)
    scroll.addSubview(bar)
    scroll.showsHorizontalScrollIndicator = false
    scroll.showsVerticalScrollIndicator = false
    scroll.clipsToBounds = false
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
    if window == nil {
      settle()
      ticker?.invalidate()
      ticker = nil
      glide?.invalidate()
      glide = nil
      // Nothing runs the capsule back to rest off screen, so it is put there.
      if holding {
        holding = false
        onHold(false)
      }
      taken = 0
      taking = 0
      centering = false
      trip = nil
      finger = nil
      draw(leaning: 0)
      setNeedsLayout()
      return
    }
    var responder: UIResponder? = self
    while let next = responder?.next {
      if let navigation = (next as? UIViewController)?.navigationController {
        navigation.interactiveContentPopGestureRecognizer?.require(toFail: touch)
        return
      }
      responder = next
    }
  }

  /** The strip lies under the buttons, so only the capsule takes touches. */
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    capsule.contains(point)
  }

  /**
   * Shows the pills and the selection. A change to the pills waits until they have stayed the same
   * for a moment. SpaceTerm Desktop opens a Tab in a burst: it adds a Tab named "Terminal",
   * selects it, and renames it for its shell, in no fixed order and within a tenth of a second.
   * The tab bar moves its tabs and its highlight at each change and cannot be told where the next
   * one leads, so shown one by one they send the highlight toward a tab that then changes width.
   */
  func show(_ next: [Item], selected next_: String) {
    if let waiting, waiting.items == next, waiting.selected == next_ { return }
    guard placed, window != nil, waiting != nil || next != items else {
      return apply(next, selected: next_)
    }
    let now = CACurrentMediaTime()
    if waiting == nil { waited = now }
    waiting = (next, next_)
    settling?.cancel()
    let work = DispatchWorkItem { [weak self] in self?.settle() }
    settling = work
    let wait = max(min(Self.quiet, waited + Self.patience - now), 0)
    DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: work)
  }

  /** Shows what waits to be shown. */
  private func settle() {
    settling?.cancel()
    settling = nil
    guard let waiting else { return }
    self.waiting = nil
    apply(waiting.items, selected: waiting.selected)
  }

  private func apply(_ next: [Item], selected next_: String) {
    let changed = next != items
    let was = lit
    items = next
    if next_ != selected || !items.contains(where: { $0.key == lit }) {
      selected = next_
      lit = next_
    }
    guard changed || lit != was || !placed else { return }
    if lit != was { departed = true }
    // New pills take the highlight once the tab bar has laid them out.
    if changed { titles = [] } else { highlight() }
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

  /** The capsule in the strip: clear of the buttons at rest, and over their room as it takes it.
   * A row that scrolls at rest is never given more room than shows all of it, and stays in the
   * strip's middle. */
  private var capsule: CGRect {
    let rest = max(bounds.width - rooms.leading - rooms.trailing, 0)
    let held = shares ? bounds.width : min(bounds.width, max(natural, rest))
    let left = rooms.leading + ((bounds.width - held) / 2 - rooms.leading) * taken
    return CGRect(x: left, y: 0, width: max(rest + (held - rest) * taken, 0), height: Self.height)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let rest = bounds.width - rooms.leading - rooms.trailing
    guard rest > 0 else { return }
    let font = font
    // The widest a pill grows: the capsule at rest less a peek of a pill on each side, never under
    // half of it. The names keep their cut while the capsule is wider, held.
    let widest = items.count > 1 ? max(rest - 2 * Self.peek, rest / 2) : rest
    let longest = max(widest - Self.padding - 2 * Self.inset, 1)
    let names = items.map { Self.cut($0.name, to: longest, font: font) }
    let whole =
      names.reduce(0) { $0 + ceil(($1 as NSString).size(withAttributes: [.font: font]).width) }
      + CGFloat(names.count) * Self.padding + 2 * Self.inset
    let fits = whole <= rest + 0.5
    var kept: (key: String, at: CGFloat)?
    let relaid = names != titles || fits != shares || (fits && spread != bounds.width)
    // The highlight on its way to a tab, which new pills may move.
    let flying = relaid && !holding ? flight : nil
    if relaid {
      kept = anchor
      titles = names
      natural = whole
      shares = fits
      spread = bounds.width
      setItems(names, font: font)
    }
    arrange()
    // The tab bar sends the highlight to where its tab lies when it is picked, so the tab is
    // picked only now that it lies in its place.
    if relaid { highlight() }
    if let flying, flying.window != nil { land(flying) }
    if let kept, let index = items.firstIndex(where: { $0.key == kept.key }) {
      let frames = tabs
      if index < frames.count {
        scroll.contentOffset.x = clamped(frames[index].midX - kept.at)
        clip()
      }
    }
    if let animated = recenter, bar.window != nil {
      recenter = nil
      let travels = departed
      departed = false
      if animated && placed && ticker != nil && trip == nil {
        centering = true
      } else if animated && placed && scrolls && (travels || trip != nil) {
        // A row already following the highlight goes on from where both are now.
        trip = (scroll.contentOffset.x, trip == nil ? nil : glass?.midX, CACurrentMediaTime())
        seen = nil
        run()
      } else {
        center(animated: animated && placed)
      }
      placed = true
    }
  }

  /** Lays the row out in the capsule as wide as it is now. The tabs share the capsule when each
   * name fits; otherwise each takes its name and the row scrolls. */
  private func arrange() {
    let capsule = capsule
    guard capsule.width > 0 else { return }
    stage.frame = bounds
    scroll.frame = capsule
    let row = shares ? capsule.width : max(capsule.width, natural)
    bar.frame = CGRect(
      x: -Self.side, y: 0, width: row + 2 * Self.side, height: Self.height + Self.below)
    scroll.contentSize = CGSize(width: row, height: Self.height)
    scrolls = row > capsule.width + 0.5
    scroll.contentOffset.x = clamped(scroll.contentOffset.x)
    bar.layoutIfNeeded()
    clip()
  }

  /**
   * Cuts a scrolling row to the capsule, and lets the lifted lens show past it, so the lens floats
   * over the capsule's ends as it does over a row that fits. The tab bar stretches its glass under
   * a finger, and the cut stretches with it. A row that fits is cut only once the finger lifts,
   * while the lens lands a little behind tabs that move as the capsule gives the buttons' room back.
   */
  private func clip() {
    guard scrolls || (!holding && ticker != nil) else {
      stage.layer.mask = nil
      return
    }
    // The row's own points lie this far from the strip's, and are drawn `lean` farther.
    let origin = scroll.frame.minX - scroll.contentOffset.x + lean
    var shape = capsule
    // Only under a finger: the tab bar also moves its glass as its tabs change, which is no stretch.
    if holding || taken > 0.001 || lean != 0, let bend {
      shape = CGRect(
        x: origin + bend.shown(shape.minX - origin + lean), y: bend.shown(y: shape.minY),
        width: shape.width * bend.wide, height: shape.height * bend.tall)
    }
    let path = UIBezierPath(roundedRect: shape, cornerRadius: shape.height / 2)
    // Once the finger lifts, the lens is let past the capsule less and less as the capsule gives
    // the buttons' room back, so the highlight it lands as stays inside.
    let reach = Self.reach * (holding ? 1 : min(max(taken, 0), 1))
    if reach > 0, let lens = part("LiquidLens", kept: &lens), let shown = lens.layer.presentation(),
      let row = scroll.layer.presentation()
    {
      let frame = shown.convert(shown.bounds, to: row)
        .offsetBy(dx: origin, dy: 0)
        .insetBy(dx: -Self.rim, dy: -Self.rim)
        .intersection(shape.insetBy(dx: -reach, dy: -reach))
      if !frame.isNull, frame.width > 0, frame.height > 0 {
        path.append(UIBezierPath(roundedRect: frame, cornerRadius: frame.height / 2))
      }
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    edges.frame = stage.bounds
    edges.path = path.cgPath
    CATransaction.commit()
    if stage.layer.mask !== edges { stage.layer.mask = edges }
  }

  /** How the tab bar shows its glass against where it lays it out, in the row's points. */
  private struct Bend {
    var laid: CGRect
    var live: CGRect
    var wide: CGFloat { live.width / laid.width }
    var tall: CGFloat { live.height / laid.height }
    /** Where the glass shows the point it lays out at `x`. */
    func shown(_ x: CGFloat) -> CGFloat { live.minX + (x - laid.minX) * wide }
    func shown(y: CGFloat) -> CGFloat { live.minY + (y - laid.minY) * tall }
  }

  /** The tab bar bends its glass under a finger: it narrows it, makes it taller, and leans it
   * toward the drag. Nil when it draws itself some other way or shows nothing yet. */
  private var bend: Bend? {
    guard let platter = part("Platter", kept: &platter), let shown = platter.layer.presentation(),
      let row = scroll.layer.presentation()
    else { return nil }
    let bend = Bend(
      laid: platter.convert(platter.bounds, to: scroll), live: shown.convert(shown.bounds, to: row))
    guard bend.laid.width > 0, bend.laid.height > 0, (0.9...1.3).contains(bend.wide),
      (0.9...1.3).contains(bend.tall)
    else { return nil }
    return bend
  }

  /**
   * Draws the row back against the part of the tab bar's lean that comes of the row's width. The
   * tab bar leans and narrows its glass by a share of the glass's width, and its glass is the whole
   * row. A row twice the capsule's width would slide twice as far under the finger as a bar the
   * capsule's width does, so the strip takes the excess back at the finger. The row is only drawn
   * there: it lies where it did, so the tab bar still finds the finger where it is. Returns whether
   * the glass is still bent.
   */
  private func steady() -> Bool {
    var next: CGFloat = 0
    var bent = false
    if let finger, let bend {
      let at = finger - (scroll.frame.minX - scroll.contentOffset.x)
      let moved = bend.shown(at) - at
      bent = abs(moved) > 0.3 || abs(bend.wide - 1) > 0.002
      next = -moved * (1 - min(capsule.width / bend.laid.width, 1))
    }
    draw(leaning: next)
    return bent
  }

  private func draw(leaning next: CGFloat) {
    guard next != lean else { return }
    lean = next
    guard next != 0 else { return stage.layer.removeAnimation(forKey: "lean") }
    // An animation that holds one value shows the row there and leaves it lying where it was.
    let hold = CABasicAnimation(keyPath: "sublayerTransform")
    hold.fromValue = CATransform3DMakeTranslation(next, 0, 0)
    hold.toValue = hold.fromValue
    hold.duration = 1_000_000
    stage.layer.add(hold, forKey: "lean")
  }

  /** The tab bar's view whose kind is named `name`, which it has no API for. Nil when the tab bar
   * draws itself some other way; the row is then cut to the capsule alone. */
  private func part(_ name: String, kept: inout UIView?) -> UIView? {
    if let kept, kept.window != nil { return kept }
    func find(_ view: UIView) -> UIView? {
      for child in view.subviews {
        if String(describing: type(of: child)).contains(name) { return child }
        if let found = find(child) { return found }
      }
      return nil
    }
    kept = find(bar)
    return kept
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
    // The tab bar gives a tab no more room than its content asks for, so a few short names leave
    // it narrower than the capsule. An image as wide as the strip, with nothing in it, asks for all
    // the room, and the tab bar then shares the capsule out among the tabs.
    let filler =
      shares
      ? UIGraphicsImageRenderer(size: CGSize(width: max(spread, 1), height: 1)).image { _ in }
        .withRenderingMode(.alwaysOriginal)
      : nil
    let was = bar.selectedItem.flatMap { $0.tag < laid.count ? laid[$0.tag] : nil }
    bar.items = names.enumerated().map { index, name in
      let item = UITabBarItem(title: name, image: filler, tag: index)
      item.accessibilityLabel = items[index].name
      return item
    }
    laid = items.map(\.key)
    // The highlight stays on the pill it was on until the tab bar has laid the new ones out.
    if let was, let index = laid.firstIndex(of: was), let all = bar.items, index < all.count {
      bar.selectedItem = all[index]
    }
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
  private var tabs: [CGRect] { frames(items.count) }

  private func frames(_ count: Int) -> [CGRect] {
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
    guard let group = groups.values.first(where: { $0.count == count }) else { return [] }
    return group.map { $0.convert($0.bounds, to: scroll) }.sorted { $0.minX < $1.minX }
  }

  /**
   * The tab a row that scrolls keeps in place when its pills change, by its pill, and how far into
   * the capsule its middle lies: the highlighted tab while its middle is in the capsule, since the
   * eye is on the highlight, and otherwise the tab nearest the capsule's middle. The tab bar gives
   * each tab a share of the row that depends on every name, so a new or renamed pill moves all the
   * others a little, and those at the row's far end the most.
   */
  private var anchor: (key: String, at: CGFloat)? {
    guard placed, scrolls else { return nil }
    let frames = frames(laid.count)
    let offset = scroll.contentOffset.x
    let middle = offset + scroll.bounds.width / 2
    guard frames.count == laid.count,
      let nearest = frames.indices.min(by: {
        abs(frames[$0].midX - middle) < abs(frames[$1].midX - middle)
      })
    else { return nil }
    var index = nearest
    if let lit = bar.selectedItem?.tag, lit < frames.count,
      (offset...offset + scroll.bounds.width).contains(frames[lit].midX)
    {
      index = lit
    }
    return (laid[index], frames[index].midX - offset)
  }

  /** The row's offset that puts the highlight in the capsule's middle, as far as the row's ends
   * allow. Nil for a row that fits. */
  private var centered: CGFloat? {
    guard scrolls, let index = items.firstIndex(where: { $0.key == lit }) else { return nil }
    let frames = tabs
    guard index < frames.count else { return nil }
    return clamped(frames[index].midX - scroll.bounds.width / 2)
  }

  /** The tab bar's highlight in the row, where it shows now. Nil when the tab bar draws it some
   * other way. */
  private var glass: CGRect? {
    guard let lens = part("LiquidLens", kept: &lens), let shown = lens.layer.presentation(),
      let row = scroll.layer.presentation()
    else { return nil }
    return shown.convert(shown.bounds, to: row)
  }

  /** The tab bar's highlight while it shows somewhere other than where it lies: on its way to a
   * tab. Nil at rest. */
  private var flight: UIView? {
    guard let lens = part("LiquidLens", kept: &lens), let shown = lens.layer.presentation(),
      abs(shown.position.x - lens.center.x) > 0.5
        || abs(shown.bounds.width - lens.bounds.width) > 0.5
    else { return nil }
    return lens
  }

  /**
   * Scrolls the row as far toward the highlight's tab as the highlight has come toward it. The tab
   * bar springs its highlight to a tab the selection moves to, faster than a scroll view scrolls,
   * so the highlight would run into the capsule's end and be cut there until the row caught up.
   * Returns whether the highlight is still on its way.
   */
  private func follow() -> Bool {
    guard let trip else {
      seen = nil
      return false
    }
    let frames = tabs
    guard let centered, let glass, let index = items.firstIndex(where: { $0.key == lit }),
      index < frames.count, CACurrentMediaTime() - trip.since < 0.6
    else {
      self.trip = nil
      center(animated: true)
      return false
    }
    // The highlight shows where the tab bar last laid it out only from the frame after.
    guard let start = trip.glass else {
      self.trip?.glass = glass.midX
      seen = glass
      return true
    }
    let whole = frames[index].midX - start
    guard abs(whole) > 1 else {
      self.trip = nil
      center(animated: true)
      return false
    }
    // The tab bar moves the highlight on once more before the frame is drawn, so the row goes
    // where the highlight will be: as far again as it came since the frame before.
    let low = glass.minX + (glass.minX - (seen ?? glass).minX)
    let high = glass.maxX + (glass.maxX - (seen ?? glass).maxX)
    seen = glass
    let done = min(max(((low + high) / 2 - start) / whole, 0), 1)
    var next = trip.from + (centered - trip.from) * done
    // The highlight stretches ahead of its middle, so the row also keeps both its ends in view.
    let least = high + Self.inset - scroll.bounds.width
    let most = low - Self.inset
    if least <= most { next = min(max(next, least), most) }
    scroll.contentOffset.x = clamped(next)
    guard done < 0.995 else {
      self.trip = nil
      scroll.contentOffset.x = centered
      return false
    }
    return true
  }

  private func center(animated: Bool) {
    guard let centered else { return }
    scroll.setContentOffset(CGPoint(x: centered, y: 0), animated: animated)
  }

  private func clamped(_ x: CGFloat) -> CGFloat {
    min(max(x, 0), max(scroll.contentSize.width - scroll.bounds.width, 0))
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
    trip = nil
    if ticker != nil {
      centering = true
    } else {
      DispatchQueue.main.async { [weak self] in self?.center(animated: true) }
    }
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
      trip = nil
      let frames = tabs
      let index = items.firstIndex { $0.key == lit }
      let start = bar.convert(touch.start, to: scroll)
      holding = index.map { $0 < frames.count && frames[$0].contains(start) } ?? false
      touch.scrolls = !holding && scrolls
      // The tab bar moves the lens with a drag from any tab. A row that scrolls keeps that for the
      // highlighted tab, so a drag from another tab scrolls the row, and a tap on it picks it.
      if touch.scrolls {
        for recognizer in bar.gestureRecognizers ?? [] where recognizer !== touch {
          recognizer.isEnabled = false
        }
      }
      if holding {
        centering = false
        onHold(true)
        run()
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
    if holding {
      holding = false
      centering = true
      onHold(false)
    }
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

  // MARK: While held

  private func run() {
    guard ticker == nil else { return }
    let ticker = CADisplayLink(target: Glide { [weak self] link in
      self?.tick(CGFloat(link.targetTimestamp - link.timestamp)) ?? false
    }, selector: #selector(Glide.step))
    ticker.add(to: .main, forMode: .common)
    self.ticker = ticker
  }

  /**
   * One frame of a held lens and of what follows its release. The capsule takes the buttons' room
   * on a spring, and gives it back, while the row stays where it is on screen. A finger near
   * either side scrolls the row, and once the finger lifts the row moves the pick to the middle.
   * The row moves under a finger that stays still, so the tab bar is told of the touch again and
   * keeps the lens under the finger. Returns whether another frame is due.
   */
  private func tick(_ elapsed: CGFloat) -> Bool {
    let elapsed = min(max(elapsed, 0), 1 / 30)
    let goal: CGFloat = holding ? 1 : 0
    var moving = abs(taken - goal) > 0.001 || abs(taking) > 0.01
    if moving {
      let left = capsule.minX
      let stiffness = pow(2 * .pi / Self.response, 2)
      let friction = 4 * .pi * Self.damping / Self.response
      var remaining = elapsed
      while remaining > 0 {
        let step = min(remaining, 1 / 240)
        taking += (-stiffness * (taken - goal) - friction * taking) * step
        taken += taking * step
        remaining -= step
      }
      if abs(taken - goal) <= 0.001 && abs(taking) <= 0.01 {
        taken = goal
        taking = 0
        moving = false
      }
      scroll.contentOffset.x += capsule.minX - left
      let glass = holding ? nil : part("LiquidLens", kept: &lens)
      let was = glass.map { [$0.center.x, $0.bounds.width] }
      arrange()
      if let glass, was != [glass.center.x, glass.bounds.width] { land(glass) }
    }
    let before = scroll.contentOffset.x
    if holding { push(elapsed) }
    if centering {
      if let centered {
        let x = scroll.contentOffset.x
        let next = x + (centered - x) * (1 - exp(-elapsed * 14))
        scroll.contentOffset.x = abs(centered - next) < 0.5 ? centered : next
        // The scroll view keeps its offset to whole pixels, so it may never equal the middle.
        if !moving && abs(scroll.contentOffset.x - centered) < 0.5 { centering = false }
      } else if !moving {
        centering = false
      }
    }
    let following = follow()
    if holding && (moving || scroll.contentOffset.x != before) { touch.resend(to: bar) }
    if holding, let place = touch.place(in: self) { finger = place.x }
    let bent = steady()
    let due = holding || moving || centering || following || bent
    if !due {
      ticker = nil
      finger = nil
      draw(leaning: 0)
    }
    clip()
    return due
  }

  /**
   * Lands the lens on its tab where the tab is now. The tab bar springs the lens to where its tab
   * was when the finger lifted or the tab was picked, and looks at the tab's place again only when
   * that spring ends. The highlight would trail tabs that move as the capsule gives the buttons'
   * room back, and miss a tab whose name changes on the way. The lens springs from where it shows
   * instead, each time its tab moves.
   */
  private func land(_ lens: UIView) {
    guard #available(iOS 18.0, *), let shown = lens.layer.presentation() else { return }
    let center = lens.center
    let bounds = lens.bounds
    UIView.performWithoutAnimation {
      lens.center = shown.position
      lens.bounds.size = shown.bounds.size
    }
    UIView.animate(.spring(duration: 0.2)) {
      lens.center = center
      lens.bounds = bounds
    }
  }

  /** Scrolls the row toward the side the held finger is near: faster the nearer it is. */
  private func push(_ elapsed: CGFloat) {
    guard scrolls, let place = touch.place(in: self) else { return }
    let capsule = capsule
    let x = place.x - capsule.minX
    let into: CGFloat
    let direction: CGFloat
    if x < Self.edge {
      into = Self.edge - x
      direction = -1
    } else if x > capsule.width - Self.edge {
      into = x - (capsule.width - Self.edge)
      direction = 1
    } else {
      return
    }
    let step = direction * min(max(into / Self.edge, 0.5), 1) * Self.speed * elapsed
    scroll.contentOffset.x = clamped(scroll.contentOffset.x + step)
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
  func place(in view: UIView) -> CGPoint? { touches.first.map { $0.location(in: view) } }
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
