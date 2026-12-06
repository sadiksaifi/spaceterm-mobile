import GlassLens
import UIKit

/**
 * Pills in a glass capsule, one of them highlighted, between optional round glass buttons. The
 * pills share the capsule's width when every name fits its share; otherwise each takes its name's
 * width and the row scrolls. A long name is cut short so that, at rest, the pills beside any pill
 * still show. A tap moves the highlight to a pill, and a tap on the highlighted pill reports a
 * reselect of it. Under a finger the highlight lifts into a glass lens that magnifies the names
 * it is over, and the capsule takes the buttons' room. A drag moves the lens over the row, and a
 * finger near either side of the capsule scrolls the row toward that side. The pill under the
 * lens is picked and centered when the finger lifts. `Lens` draws the lens.
 *
 * While the held capsule has the buttons' room, the trailing button's action lies at the row's
 * end as a pill of its symbol. A finger that comes onto that pill takes the lens there in one
 * jump, and lifting there does what a tap on the button does. The highlight then stays on that
 * pill until the pill the action adds takes its place.
 *
 * Every view lies where `layout()` puts it, from the content, the bar's size, and the held finger.
 * A change is that layout inside one spring. Springs add up, so a change that comes while another
 * is under way bends the motion and starts nothing over.
 */
final class PillBar: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
  struct Item: Equatable {
    var key = ""
    var name = ""
    /** The work the pill's program reports, shown before its name. */
    var progress: Progress?
    /** What VoiceOver says of `progress`. */
    var status = ""
  }

  /** Work as SpaceTerm Desktop shows it on a Tab's glyph. */
  enum Progress: Equatable {
    /** How far it has come, from 0 to 1. */
    case busy(CGFloat)
    case indeterminate
    case error
    case paused
  }

  /** A round glass button beside the capsule. */
  struct Side: Equatable {
    /** An SF Symbol. */
    var symbol = ""
    var label = ""
    var disabled = false
    /** Whether a tap on its place counts while a sheet on its way down still covers it. */
    var underSheet = false
  }

  struct Content: Equatable {
    /** What the pills are of. Those of another row come in placed, not moving from this row's. */
    var row = ""
    var items: [Item] = []
    var selected = ""
    var leading: Side?
    var trailing: Side?
  }

  var onSelect: (String) -> Void = { _ in }
  var onReselect: (String) -> Void = { _ in }
  var onLeading: () -> Void = {}
  var onTrailing: () -> Void = {}

  /** The space between a button and the capsule. */
  private static let gap: CGFloat = 12
  /** The highlight sits this far inside the capsule. */
  private static let inset: CGFloat = 4
  /** The space either side of a name in its pill. */
  private static let pad: CGFloat = 19.5
  /** The room a progress mark takes before a name, with the space after it. */
  fileprivate static let markRoom = ProgressMark.size + 6
  /** How far the highlight stands past its pill at either side, over the room beside the names
   * next to it, as the system tab bar's does. */
  private static let spill: CGFloat = 10
  /** The names' size at the default text size. */
  private static let text: CGFloat = 18
  /** An end with pills past it fades over this width. */
  private static let fade: CGFloat = 14
  /** How far the held lens stands past the capsule, at its top and bottom and at either end. */
  private static let reach: CGFloat = 5
  /** How much the held lens outgrows the highlight in each direction. */
  private static let grow: CGFloat = 2 * (inset + reach)
  /** How much larger the held lens shows the names it is over. */
  private static let zoom: CGFloat = 1.16
  /** How much of the pills beside the widest pill shows at rest, on each side of it. */
  private static let peek: CGFloat = 44
  /** Near this distance from either side of the capsule, a held finger scrolls the row. */
  private static let edge: CGFloat = 44
  /** How fast the row scrolls with the finger at the capsule's side, in points a second. */
  private static let speed: CGFloat = 520
  /** A finger that stays on the highlight this long takes the buttons' room without moving. */
  private static let stay: TimeInterval = 0.15
  /** A touch that moves less than this is a tap. */
  private static let slop: CGFloat = 10
  /** How far onto the trailing action's pill a finger comes before the lens jumps there, and how
   * far off it before the lens jumps back. */
  private static let latch: CGFloat = 6
  /** How much of the trailing action's pill shows beside the lens. In the lens it shows in full. */
  private static let faint: CGFloat = 0.55
  /** How long the highlight stays on the trailing action's pill for what the action adds. */
  private static let patience: TimeInterval = 2

  private let leading = SideButton()
  private let trailing = SideButton()
  private let glass = UIVisualEffectView(effect: UIGlassEffect())
  /** The capsule's inside, which cuts the row to the capsule and fades its ends. */
  private let pane = UIView()
  private let edges = Edges()
  private let scroll = UIScrollView()
  /** The highlight at rest, which gives way to the lens while held. */
  private let fill = UIView()
  /** The pills in a line, apart from the highlight, so the lens's shape is cut out of them alone. */
  private let line = UIView()
  /** The lens's shape in the line, where the lens draws the names and the line does not. */
  private let hole = CAShapeLayer()
  /** Over the capsule and uncut, in the row's points: the lens stands past the capsule. */
  private let float = UIView()
  private let place = Place()
  private let lens = Lens()
  /** The trailing button's action as a pill at the row's end, while held. */
  private lazy var extra = PillView(font: font) {}
  private let tap = UITapGestureRecognizer()
  private let press = UILongPressGestureRecognizer()
  private let feedback = UISelectionFeedbackGenerator()
  /** For the lens's jump onto the trailing action's pill. */
  private let thud = UIImpactFeedbackGenerator(style: .medium)

  private var content = Content()
  /** The highlighted pill: the selection, or a pill picked a moment ago that it has yet to follow. */
  private var lit = ""
  private var pills: [String: PillView] = [:]
  /** The pills laid out now and where, in the row's points. */
  private var keys: [String] = []
  private var frames: [CGRect] = []
  /** Where the trailing action's pill lies in the row, while it does. */
  private var added: CGRect?
  /** Whether the trailing action was taken from its pill and what it adds has yet to come. The
   * pill stays and has the highlight until then. */
  private var pending = false
  /** The pill that took the highlight from the trailing action's pill, until the selection
   * follows. It may be another's pill, so the highlight goes back if the selection does not. */
  private var adopted: String?
  /** Counts the trailing action's takings from its pill. */
  private var takes = 0
  /** The lens's shape as last cut out of the row's names. */
  private var cut: CGRect?
  /** Whether the lens is on its way down to the highlight's place, which may still move. */
  private var landing = false
  /** Each name's width in the font it was measured in. */
  private var measured: [String: CGFloat] = [:]
  private var hold: Hold?
  /** The size the views were last laid out for. */
  private var laid = CGSize.zero
  private var ticker: CADisplayLink?
  /** Counts the lens's lifts and landings, so a landing overtaken by a lift hides nothing. */
  private var turns = 0
  private var stretch = Stretch()

  /** A finger on the highlight. */
  private struct Hold {
    /** Where the finger came down and where it is, in the bar. */
    var start: CGPoint
    var now: CGPoint
    /** The pill it came down on, and the pill under the lens. */
    var from: String
    var over: String
    /** How far right of the pill's middle the finger came down. */
    var grab: CGFloat
    /** The row's offset as the finger came down, and the offset that keeps the pill under the
     * finger as the capsule widens. */
    var origin: CGFloat
    var base: CGFloat
    /** How far a finger near a side scrolled the row. */
    var scrolled: CGFloat = 0
    /** Whether the finger has moved `slop` or farther. */
    var moved = false
    /** Whether the capsule has taken the buttons' room: once the finger moves or stays. */
    var wide = false
    /** Whether the lens is on the trailing action's pill. */
    var acts = false
  }

  /**
   * How much wider and flatter the lens is for moving along the row, as a share of its size. It
   * grows with the lens's speed and springs back when the lens stops.
   */
  private struct Stretch {
    var amount: CGFloat = 0
    private var rate: CGFloat = 0
    private var last: (x: CGFloat, time: CFTimeInterval)?

    /** The amount a frame later, with the lens's middle now at `x` of the bar. */
    mutating func step(to x: CGFloat, at time: CFTimeInterval) -> CGFloat {
      defer { last = (x, time) }
      guard let last else { return amount }
      let passed = CGFloat(min(max(time - last.time, 1.0 / 240), 1.0 / 20))
      let aim = min(abs(x - last.x) / passed / 5000, 0.14)
      rate += (320 * (aim - amount) - 22 * rate) * passed
      amount = min(max(amount + rate * passed, -0.05), 0.2)
      // At rest once it is too small to see, so a still lens is the same from frame to frame.
      if aim == 0, abs(amount) < 0.0005, abs(rate) < 0.01 {
        amount = 0
        rate = 0
      }
      return amount
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    // The bar keeps its height, so names stop growing where they would no longer fit it.
    maximumContentSizeCategory = .extraExtraExtraLarge

    glass.cornerConfiguration = .capsule()
    pane.clipsToBounds = true
    pane.cornerConfiguration = .capsule()
    pane.mask = edges
    scroll.showsHorizontalScrollIndicator = false
    scroll.showsVerticalScrollIndicator = false
    scroll.contentInsetAdjustmentBehavior = .never
    scroll.scrollsToTop = false
    scroll.clipsToBounds = false
    scroll.delegate = self
    scroll.accessibilityTraits = .tabBar
    scroll.accessibilityContainerType = .semanticGroup
    // Darker than the glass in the dark, as the system tab bar's highlight is.
    fill.backgroundColor = UIColor { traits in
      UIColor.black.withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.46 : 0.08)
    }
    fill.cornerConfiguration = .capsule()
    fill.isUserInteractionEnabled = false
    float.isUserInteractionEnabled = false
    hole.fillRule = .evenOdd
    place.alpha = 0
    // The button is the action's control for assistive technologies.
    extra.isAccessibilityElement = false
    extra.isUserInteractionEnabled = false
    extra.alpha = 0
    lens.look = { [weak self] in self?.sight() }

    addSubview(glass)
    addSubview(pane)
    pane.addSubview(scroll)
    scroll.addSubview(fill)
    scroll.addSubview(line)
    line.addSubview(extra)
    addSubview(float)
    float.addSubview(place)
    addSubview(leading)
    addSubview(trailing)
    addSubview(lens)

    leading.onTap = { [weak self] in self?.onLeading() }
    trailing.onTap = { [weak self] in self?.onTrailing() }
    tap.addTarget(self, action: #selector(tapped))
    tap.delegate = self
    scroll.addGestureRecognizer(tap)
    // No wait and no limit: the lens lifts as the finger lands, and follows it anywhere.
    press.minimumPressDuration = 0
    press.allowableMovement = .greatestFiniteMagnitude
    press.addTarget(self, action: #selector(pressed))
    press.delegate = self
    scroll.addGestureRecognizer(press)

    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (bar: PillBar, _) in
      bar.measured = [:]
      bar.laid = .zero
      bar.setNeedsLayout()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  // MARK: Content

  func show(_ next: Content) {
    guard next != content else { return }
    let last = content
    let was = lit
    // Read before the content changes: where the row is held while its pills change.
    let kept = anchor
    content = next
    if next.selected != last.selected || !next.items.contains(where: { $0.key == lit }) {
      lit = next.selected
    }
    leading.side = next.leading
    trailing.side = next.trailing
    let fresh = next.row != last.row
    if pending {
      let had = Set(last.items.map(\.key))
      if let new = next.items.last(where: { !had.contains($0.key) }), !fresh {
        // What the action adds takes the highlight from the action's pill, also when the
        // selection has yet to follow.
        pending = false
        if next.selected == last.selected {
          lit = new.key
          adopted = new.key
        }
      } else if fresh || next.selected != last.selected || next.trailing?.disabled != false {
        pending = false
      }
    }
    if let adopted, next.selected != last.selected || lit != adopted { self.adopted = nil }
    if let hold, fresh || !next.items.contains(where: { $0.key == hold.from }) { drop(picking: false) }
    // Before the bar has a size, its first layout places everything.
    guard laid != .zero else { return }
    if fresh {
      UIView.performWithoutAnimation {
        layout()
        center()
      }
      return
    }
    move {
      self.layout()
      guard self.hold == nil else { return }
      // The highlight's new pill comes to the middle. With the highlight where it was, the row
      // stays where it is, around the pill it showed.
      if self.lit != was || kept == nil { self.center() } else if let kept { self.settle(kept) }
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    lens.frame = bounds.insetBy(dx: -Lens.margin, dy: -Lens.margin)
    guard laid != bounds.size, bounds.width > 0 else { return }
    let first = laid == .zero
    laid = bounds.size
    if first {
      UIView.performWithoutAnimation {
        layout()
        center()
      }
    } else {
      layout()
      if hold == nil { center() }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window == nil else { return }
    drop(picking: false)
    land()
  }

  // MARK: Layout

  /** The capsule at rest, between the buttons. */
  private var rest: CGRect {
    let room = bounds.height + Self.gap
    let before = content.leading == nil ? 0 : room
    let after = content.trailing == nil ? 0 : room
    return CGRect(
      x: before, y: 0, width: max(bounds.width - before - after, 0), height: bounds.height)
  }

  /** The capsule now: a held one takes the buttons' room, but for a tap. */
  private var box: CGRect { hold?.wide == true ? bounds : rest }

  /** The furthest the row scrolls. */
  private var end: CGFloat { max(scroll.contentSize.width - scroll.bounds.width, 0) }

  private var font: UIFont {
    UIFontMetrics(forTextStyle: .body).scaledFont(
      for: .systemFont(ofSize: Self.text), compatibleWith: traitCollection)
  }

  private func width(of name: String, in font: UIFont) -> CGFloat {
    if let width = measured[name] { return width }
    let width = ceil((name as NSString).size(withAttributes: [.font: font]).width)
    measured[name] = width
    return width
  }

  /**
   * Puts every view where the content, the bar's size, and the held finger say. Inside a spring it
   * moves them there. The row's offset is the caller's, but under a held finger, which sets it.
   */
  private func layout() {
    let box = self.box
    let high = bounds.height
    let wide = hold?.wide == true
    glass.frame = box
    pane.frame = box
    edges.frame = pane.bounds
    scroll.frame = pane.bounds
    float.frame = box

    // A held capsule takes the buttons' room, so they slide off to the sides.
    let room = high + Self.gap
    leading.frame = CGRect(x: wide ? -room : 0, y: 0, width: high, height: high)
    trailing.frame = CGRect(
      x: bounds.width - high + (wide ? room : 0), y: 0, width: high, height: high)
    for button in [leading, trailing] {
      button.alpha = wide ? 0 : 1
      button.isUserInteractionEnabled = hold == nil
    }

    let items = content.items
    let font = self.font
    let names = items.map { width(of: $0.name, in: font) + ($0.progress == nil ? 0 : Self.markRoom) }
    // The pills lie clear of the capsule's ends by the highlight's room there.
    let margin = Self.inset + Self.spill
    // The trailing action's pill takes its width from the row's end: while the capsule is wide,
    // and while what the action adds is awaited.
    let action = wide || pending ? content.trailing.flatMap { $0.disabled ? nil : $0 } : nil
    let acting = action.map { extra.show(symbol: $0.symbol, font: font) + 2 * Self.pad }
    let row = max(box.width - 2 * margin - (acting ?? 0), 0)
    // The widest a pill grows: the row at rest less a peek of a pill on each side, so the pills
    // keep their widths while held. Never under half the row, so a narrow one still shows a name.
    let resting = max(rest.width - 2 * margin, 0)
    let widest = items.count > 1 ? max(resting - 2 * Self.peek, resting / 2) : .infinity
    // The pills share the row when each name with its room fits its share of the capsule: the
    // highlight's room at the ends is the names' to use. Otherwise each takes its own width, cut
    // to `widest` and to the row.
    let cut = names.map { min($0 + 2 * Self.pad, widest, row) }
    let share = max(box.width - 2 * Self.inset - (acting ?? 0), 0) / CGFloat(max(cut.count, 1))
    let shares = cut.allSatisfy { $0 <= share }
    let widths = shares ? cut.map { _ in row / CGFloat(cut.count) } : cut
    var x = margin
    frames = widths.map { width in
      defer { x += width }
      return CGRect(x: x, y: Self.inset, width: width, height: max(high - 2 * Self.inset, 0))
    }
    keys = items.map(\.key)
    if let acting, !frames.isEmpty {
      let frame = CGRect(x: x, y: Self.inset, width: acting, height: max(high - 2 * Self.inset, 0))
      // It comes in at its place.
      if added == nil {
        UIView.performWithoutAnimation { extra.place(frame, text: acting - 2 * Self.pad) }
      }
      extra.place(frame, text: acting - 2 * Self.pad)
      extra.alpha = pending ? 1 : Self.faint
      added = frame
      x += acting
    } else {
      // Quickly, so it is gone before the pill that takes its place has come in.
      if added != nil {
        UIView.animate(withDuration: 0.1, delay: 0, options: .beginFromCurrentState) {
          self.extra.alpha = 0
        }
      }
      added = nil
    }
    scroll.contentSize = CGSize(width: x + margin, height: high)
    line.frame = CGRect(origin: .zero, size: scroll.contentSize)

    var leaving = pills
    for (index, item) in items.enumerated() {
      let frame = frames[index]
      // A pill that shares the row is narrower than its name's room, by the highlight's room.
      let around = shares ? Self.pad - Self.spill : Self.pad
      let text = min(names[index], max(frame.width - 2 * around, 0))
      leaving[item.key] = nil
      if let pill = pills[item.key] {
        pill.name = item.name
        pill.show(item.progress, status: item.status)
        pill.selected = item.key == content.selected
        pill.place(frame, text: text)
      } else {
        // A new pill comes in at its place.
        let pill = PillView(font: font) { [weak self] in self?.activate(item.key) }
        pills[item.key] = pill
        UIView.performWithoutAnimation {
          pill.name = item.name
          pill.show(item.progress, status: item.status)
          pill.selected = item.key == content.selected
          pill.place(frame, text: text)
          pill.alpha = 0
          line.addSubview(pill)
        }
        pill.alpha = 1
      }
    }
    for (key, pill) in leaving {
      pills[key] = nil
      pill.isUserInteractionEnabled = false
      UIView.animate(withDuration: 0.2, delay: 0, options: .beginFromCurrentState) {
        pill.alpha = 0
      } completion: { _ in
        pill.removeFromSuperview()
      }
    }
    scroll.accessibilityElements = items.compactMap { pills[$0.key] }

    if pending, hold == nil, let added {
      fill.isHidden = false
      fill.frame = added.insetBy(dx: -Self.spill, dy: 0)
    } else if let index = keys.firstIndex(of: hold?.over ?? lit) {
      fill.isHidden = false
      fill.frame = spot(index)
    } else {
      fill.isHidden = true
    }
    if hold != nil {
      track()
    } else if landing, !fill.isHidden {
      // A lens on its way down lands where the highlight is now.
      place.center = CGPoint(x: fill.frame.midX, y: bounds.height / 2)
      place.resize(fill.frame.size)
    }
  }

  /** Where the highlight lies on the pill at `index`: past it at either side. */
  private func spot(_ index: Int) -> CGRect {
    frames[index].insetBy(dx: -Self.spill, dy: 0)
  }

  /** A spring that moves what `changes` lays out, without a bounce that would show past an end. */
  private func move(_ changes: @escaping () -> Void) {
    UIView.animate(
      springDuration: 0.36, bounce: 0, options: [.allowUserInteraction, .beginFromCurrentState],
      animations: changes)
  }

  /** The bar's own spring, for the capsule and the lens under a finger. */
  private func spring(_ changes: @escaping () -> Void) {
    UIView.animate(
      springDuration: 0.34, bounce: 0.2, options: [.allowUserInteraction, .beginFromCurrentState],
      animations: changes)
  }

  // MARK: The row's offset

  private func clamped(_ offset: CGFloat) -> CGFloat { min(max(offset, 0), end) }

  /** Sets the row's offset, which ends a scroll still coasting. */
  private func slide(to offset: CGFloat) {
    if scroll.isDecelerating { scroll.setContentOffset(scroll.contentOffset, animated: false) }
    scroll.contentOffset.x = clamped(offset)
  }

  /** Brings the highlighted pill to the middle, as far as the row's ends allow. */
  private func center() {
    // The trailing action's pill, at the row's end, while it has the highlight.
    if pending, added != nil { return slide(to: end) }
    guard let index = keys.firstIndex(of: lit) else { return slide(to: 0) }
    slide(to: frames[index].midX - scroll.bounds.width / 2)
  }

  /**
   * A pill the row shows and where its middle is in the capsule, to hold the row there while its
   * pills change: the highlighted pill when it shows, else the pill nearest the middle. Nil for a
   * row that fits.
   */
  private var anchor: (key: String, at: CGFloat)? {
    guard end > 0, !frames.isEmpty else { return nil }
    let offset = scroll.contentOffset.x
    let middle = offset + scroll.bounds.width / 2
    var index = frames.indices.min { abs(frames[$0].midX - middle) < abs(frames[$1].midX - middle) }!
    if let highlighted = keys.firstIndex(of: lit),
      (offset...offset + scroll.bounds.width).contains(frames[highlighted].midX)
    {
      index = highlighted
    }
    return (keys[index], frames[index].midX - offset)
  }

  private func settle(_ kept: (key: String, at: CGFloat)) {
    guard let index = keys.firstIndex(of: kept.key) else { return center() }
    slide(to: frames[index].midX - kept.at)
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    let offset = scroll.contentOffset.x
    float.bounds.origin.x = offset
    edges.fade(
      start: min(max(offset / Self.fade, 0), 1), end: min(max((end - offset) / Self.fade, 0), 1))
  }

  // MARK: Taps

  /** The pill a touch at `x` of the row is on: the highlighted one anywhere on its highlight. */
  private func pill(at x: CGFloat) -> Int? {
    if let index = keys.firstIndex(of: lit), spot(index).contains(CGPoint(x: x, y: spot(index).midY))
    {
      return index
    }
    guard let first = frames.first, let last = frames.last,
      (first.minX - Self.spill..<last.maxX + Self.spill).contains(x)
    else { return nil }
    return frames.firstIndex { x < $0.maxX } ?? frames.count - 1
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    // A touch on a coasting row stops it and is nothing more.
    guard !scroll.isDecelerating, let index = pill(at: touch.location(in: scroll).x) else {
      return false
    }
    // The highlight takes a touch as it lands, to lift. The other pills wait to tell a tap from
    // a scroll.
    let highlighted = keys[index] == lit
    return recognizer === press ? highlighted && hold == nil : !highlighted
  }

  @objc private func tapped() {
    guard let index = pill(at: tap.location(in: scroll).x) else { return }
    activate(keys[index])
  }

  /**
   * A tap on a pill picks it. On the highlighted pill it reselects it, once it is the selected
   * one: a pill picked a moment ago, which the selection has yet to follow, is picked already.
   * A pill highlighted on a guess is picked.
   */
  private func activate(_ key: String) {
    guard key != lit else {
      if key == content.selected {
        onReselect(key)
      } else if key == adopted {
        // Highlighted on a guess, which the tap makes a pick.
        adopted = nil
        onSelect(key)
      }
      return
    }
    lit = key
    pending = false
    adopted = nil
    onSelect(key)
    guard hold == nil else { return }
    move {
      self.layout()
      self.center()
    }
  }

  // MARK: The lens

  @objc private func pressed() {
    let point = press.location(in: self)
    switch press.state {
    case .began:
      lift(at: point)
    case .changed:
      guard hold != nil else { return }
      if finger(at: point) {
        widen()
        // The lens comes under the finger from wherever the widening capsule took its pill.
        UIView.animate(
          springDuration: 0.22, bounce: 0.1,
          options: [.allowUserInteraction, .beginFromCurrentState]
        ) { self.track() }
      } else {
        track()
      }
      push()
    case .ended:
      // Where the finger lifts decides, which may be off where it last moved to.
      if hold != nil {
        _ = finger(at: point)
        track()
      }
      drop(picking: true)
    default:
      drop(picking: false)
    }
  }

  /** Takes the held finger's place. Returns whether this move is the one that makes it a drag. */
  private func finger(at point: CGPoint) -> Bool {
    guard let start = hold?.start else { return false }
    hold?.now = point
    guard hold?.moved == false,
      abs(point.x - start.x) >= Self.slop || abs(point.y - start.y) >= Self.slop
    else { return false }
    hold?.moved = true
    return true
  }

  /** Lifts the highlight into the lens under a finger that landed on it. */
  private func lift(at point: CGPoint) {
    guard hold == nil, let index = keys.firstIndex(of: lit) else { return }
    let offset = scroll.contentOffset.x
    let frame = spot(index)
    let middle = CGPoint(x: frame.midX, y: bounds.height / 2)
    turns += 1
    pending = false
    landing = false
    UIView.performWithoutAnimation {
      place.center = middle
      place.resize(frame.size)
      place.magnify(1)
      place.alpha = 0
    }
    // The capsule's left end moves out by the leading button's room, and the row with it.
    hold = Hold(
      start: point, now: point, from: lit, over: lit,
      grab: point.x - (rest.minX + frame.midX - offset), origin: offset, base: offset - rest.minX)
    feedback.prepare()
    thud.prepare()
    // A lens that cannot draw leaves the highlight as it is, to move from pill to pill.
    if lens.ready {
      stretch = Stretch()
      lens.start()
      // The fill gives way to the glass quickly, so the highlight never goes away.
      UIView.animate(withDuration: 0.08, delay: 0, options: [.curveEaseOut, .beginFromCurrentState])
      {
        self.fill.alpha = 0
        self.place.alpha = 1
      }
    }
    // The lens grows out of the fill, quicker and springier than the bar's other motion.
    UIView.animate(
      springDuration: 0.26, bounce: 0.34, options: [.allowUserInteraction, .beginFromCurrentState]
    ) {
      self.place.resize(
        CGSize(width: frame.width + Self.grow, height: frame.height + Self.grow))
      self.place.magnify(Self.zoom)
    }
    spring { self.track() }
    // A tap lifts the lens and leaves the buttons be. A finger that stays takes their room.
    let turn = turns
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.stay) { [weak self] in
      if self?.turns == turn { self?.widen() }
    }
  }

  /** Gives the held capsule the buttons' room. */
  private func widen() {
    guard hold?.wide == false else { return }
    hold?.wide = true
    spring { self.layout() }
  }

  /**
   * Puts the lens and the row where the held finger says. Until the finger moves, the lens stays
   * on the pill it landed on, wherever the widening capsule takes that pill. Then it is under the
   * finger, as far from the lens's middle as the finger landed from the pill's, and stops at the
   * first and last pills. It takes the width of the name under it, between those of the pills
   * either side of its middle.
   */
  private func track() {
    guard let hold, let from = keys.firstIndex(of: hold.from), let first = frames.first,
      let last = frames.last
    else { return }
    let offset = hold.wide ? clamped(hold.base + hold.scrolled) : hold.origin
    if scroll.contentOffset.x != offset { scroll.contentOffset.x = offset }

    // A finger that comes onto the trailing action's pill takes the lens there in one jump, and
    // one that comes off it takes the lens back under it.
    let finger = hold.now.x - box.minX + offset
    let acts =
      hold.moved
      && added.map { finger > $0.minX + (hold.acts ? -Self.latch : Self.latch) } == true
    if acts != hold.acts {
      self.hold?.acts = acts
      if acts { thud.impactOccurred() } else { feedback.selectionChanged() }
      feedback.prepare()
      thud.prepare()
      UIView.animate(
        springDuration: 0.3, bounce: 0.32, options: [.allowUserInteraction, .beginFromCurrentState]
      ) { self.track() }
      return
    }
    if acts, let added {
      let frame = added.insetBy(dx: -Self.spill, dy: 0)
      place.center = CGPoint(x: frame.midX, y: bounds.height / 2)
      place.resize(CGSize(width: frame.width + Self.grow, height: frame.height + Self.grow))
      UIView.performWithoutAnimation { fill.frame = frame }
      return
    }

    let under = hold.now.x - hold.grab - box.minX + offset
    var middle = min(max(hold.moved ? under : frames[from].midX, first.midX), last.midX)
    var span = self.span(at: middle)
    // Within reach of the capsule's ends, also when the finger is past them. The lens is as wide
    // as the name it then shows, and picks the pill it shows.
    for _ in 0..<2 {
      let half = span.width / 2 + Self.spill + Self.grow / 2
      let low = offset - Self.reach + half
      let high = offset + scroll.bounds.width + Self.reach - half
      middle = low <= high ? min(max(middle, low), high) : offset + scroll.bounds.width / 2
      span = self.span(at: middle)
    }
    let size = CGSize(
      width: span.width + 2 * Self.spill + Self.grow, height: first.height + Self.grow)
    let shown = CGPoint(x: middle, y: bounds.height / 2)
    place.center = shown
    place.resize(size)

    UIView.performWithoutAnimation { fill.frame = spot(span.over) }
    let over = keys[span.over]
    guard over != hold.over else { return }
    self.hold?.over = over
    feedback.selectionChanged()
    feedback.prepare()
  }

  /** The pill a lens with its middle at `x` of the row is over, and its width there: between the
   * widths of the pills either side of `x`. */
  private func span(at x: CGFloat) -> (over: Int, width: CGFloat) {
    let after = frames.firstIndex { $0.midX >= x } ?? frames.count - 1
    let before = max(after - 1, 0)
    let (one, two) = (frames[before], frames[after])
    let along = two.midX > one.midX ? (x - one.midX) / (two.midX - one.midX) : 1
    return (along < 0.5 ? before : after, one.width + (two.width - one.width) * along)
  }

  /** Lands the lens: on the pill under it, which a drag picks, or back where it lifted from. */
  private func drop(picking: Bool) {
    guard let hold else { return }
    self.hold = nil
    ticker?.invalidate()
    ticker = nil
    var offset: CGFloat? = hold.origin
    turns += 1
    let turn = turns
    if picking, hold.acts {
      // The lens lands on the action's pill, which keeps the highlight for what the action adds.
      pending = true
      adopted = nil
      takes += 1
      let take = takes
      onTrailing()
      offset = nil
      // The selection says what the action added. Without its word, the highlight goes back.
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.patience) { [weak self] in
        guard let self, self.takes == take, self.pending || self.adopted != nil else { return }
        self.pending = false
        if self.lit == self.adopted { self.lit = self.content.selected }
        self.adopted = nil
        self.move {
          self.layout()
          if self.hold == nil { self.center() }
        }
      }
    } else if picking, !hold.moved {
      // A tap on the highlighted pill is its own event; a drag, even back to the pill, is not.
      // Nor is a tap on a pill the highlight left while it was held.
      if hold.from == lit { activate(lit) }
    } else if picking, keys.contains(hold.over) {
      if hold.over != lit {
        lit = hold.over
        onSelect(lit)
      }
      offset = nil
    }
    // The row goes back to where it was only around the pill it was held by.
    if lit != hold.from { offset = nil }
    landing = true
    spring {
      self.layout()
      if let offset { self.slide(to: offset) } else { self.center() }
      self.place.magnify(1)
    }
    // The glass gives way to the fill once the lens has shrunk onto the pill, where its names
    // match the row's again.
    UIView.animate(
      withDuration: 0.14, delay: 0.2, options: [.curveEaseInOut, .beginFromCurrentState]
    ) {
      self.fill.alpha = 1
      self.place.alpha = 0
    } completion: { _ in
      if self.turns == turn { self.land() }
    }
  }

  /** Ends the lens's drawing and gives the names back to the row. */
  private func land() {
    landing = false
    lens.stop()
    line.layer.mask = nil
    cut = nil
  }

  /**
   * What the lens shows this frame: its place, the capsule and the names, each where UIKit's
   * springs have it now. It also cuts the lens's shape out of the row's names, which the lens
   * draws, so the two change in the same frame.
   */
  private func sight() -> Lens.Look? {
    guard let onto = lens.layer.presentation(), let at = place.layer.presentation(),
      let capsule = glass.layer.presentation(), let row = line.layer.presentation()
    else { return nil }
    // The lens is wider and flatter the faster it moves along the row.
    var frame = at.convert(at.bounds, to: onto)
    let more = stretch.step(to: frame.midX, at: CACurrentMediaTime())
    let spare = CGSize(width: frame.width * more / 2, height: -frame.height * more / 6)
    frame = frame.insetBy(dx: -spare.width, dy: -spare.height)
    let shape = at.convert(at.bounds, to: row).insetBy(dx: -spare.width, dy: -spare.height)
    if shape != cut || line.layer.mask !== hole {
      let path = CGMutablePath()
      path.addRect(row.bounds.insetBy(dx: -1000, dy: -1000))
      let round = min(shape.width, shape.height) / 2
      if round > 0 { path.addRoundedRect(in: shape, cornerWidth: round, cornerHeight: round) }
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      hole.path = path
      // From the lens's first frame its names take over from the row's, which they match until
      // the lens grows.
      if line.layer.mask !== hole { line.layer.mask = hole }
      CATransaction.commit()
      cut = shape
    }

    let zoom = place.zoom
    // Each as much as its pill shows now. The trailing action's pill, faint in the row, shows
    // in full.
    let names = (keys.compactMap { pills[$0] } + [extra]).compactMap {
      pill -> Lens.Name? in
      let label = pill.label
      guard let shown = label.layer.presentation(), let whole = pill.layer.presentation() else {
        return nil
      }
      let alpha = CGFloat(whole.opacity) / (pill === extra ? Self.faint : 1)
      guard alpha > 0.01 else { return nil }
      // The name as laid out, where its middle is now.
      let middle = shown.convert(CGPoint(x: shown.bounds.midX, y: shown.bounds.midY), to: onto)
      let size = label.bounds.size
      return Lens.Name(
        .label(label),
        frame: CGRect(
          x: middle.x - size.width / 2, y: middle.y - size.height / 2, width: size.width,
          height: size.height),
        alpha: min(alpha, 1))
    }
    return Lens.Look(
      frame: frame, capsule: capsule.convert(capsule.bounds, to: onto), zoom: zoom,
      lift: (zoom - 1) / (Self.zoom - 1), glass: CGFloat(at.opacity), names: names)
  }

  // MARK: Scrolling under a held finger

  /**
   * The side the row scrolls toward while held, -1 for the left and 1 for the right: that of a
   * finger near a side of the capsule, or of the pill under the lens while that side of it is out
   * of view.
   */
  private var pushing: Int {
    guard let hold, let over = keys.firstIndex(of: hold.over) else { return 0 }
    let width = scroll.bounds.width
    guard width > 2 * Self.edge else { return 0 }
    let offset = scroll.contentOffset.x
    let shown = hold.now.x - box.minX
    let frame = frames[over]
    if offset > 0, shown < Self.edge || (frame.minX < offset - 0.5 && shown < width / 2) {
      return -1
    }
    if offset < end,
      shown > width - Self.edge || (frame.maxX > offset + width + 0.5 && shown > width / 2)
    {
      return 1
    }
    return 0
  }

  private func push() {
    guard pushing != 0, ticker == nil else { return }
    let link = CADisplayLink(target: self, selector: #selector(tick))
    link.add(to: .main, forMode: .common)
    ticker = link
  }

  /** Scrolls the row one frame toward `pushing`: faster the nearer the finger is to the side,
   * and at least at half speed while the pill under the lens is out of view. */
  @objc private func tick(_ link: CADisplayLink) {
    let side = pushing
    guard let hold, side != 0 else {
      ticker?.invalidate()
      ticker = nil
      return
    }
    let shown = hold.now.x - box.minX
    let into = side < 0 ? Self.edge - shown : shown - (scroll.bounds.width - Self.edge)
    let step =
      CGFloat(side) * min(max(into / Self.edge, 0.5), 1) * Self.speed
      * CGFloat(link.targetTimestamp - link.timestamp)
    // Within the row's ends, so moving back from an edge moves the row at once.
    self.hold?.scrolled = min(max(hold.scrolled + step, -hold.base), end - hold.base)
    track()
  }
}

/** A pill's name in the row, after the mark of its progress. */
private final class PillView: UIView {
  let label = UILabel()
  private let mark = ProgressMark()
  private let activate: () -> Void

  var name = "" {
    didSet {
      guard name != oldValue else { return }
      accessibilityLabel = name
      // A rename fades the new name in over the old, where a plain change would jump. The fade
      // is the label's own, so it moves with the label.
      if UIView.areAnimationsEnabled {
        let fade = CATransition()
        fade.type = .fade
        fade.duration = 0.18
        label.layer.add(fade, forKey: "name")
      }
      label.text = name
    }
  }

  var selected = false {
    didSet { accessibilityTraits = selected ? [.button, .selected] : .button }
  }

  init(font: UIFont, activate: @escaping () -> Void) {
    self.activate = activate
    super.init(frame: .zero)
    isAccessibilityElement = true
    accessibilityTraits = .button
    label.font = font
    label.adjustsFontForContentSizeCategory = true
    label.textAlignment = .center
    label.lineBreakMode = .byTruncatingTail
    // The name keeps its middle while its width moves.
    label.contentMode = .center
    label.textColor = .label
    addSubview(label)
    mark.isHidden = true
    addSubview(mark)
  }

  /** Shows `progress` before the name, and tells VoiceOver of it as `status`. */
  func show(_ progress: PillBar.Progress?, status: String) {
    mark.progress = progress
    mark.isHidden = progress == nil
    accessibilityValue = progress == nil ? nil : status
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** Shows an SF Symbol in place of a name, for a pill that is an action. Returns its width. */
  func show(symbol: String, font: UIFont) -> CGFloat {
    let text = NSMutableAttributedString()
    let size = UIImage.SymbolConfiguration(font: font)
    if let image = UIImage(systemName: symbol, withConfiguration: size) {
      text.append(NSAttributedString(attachment: NSTextAttachment(image: image)))
    }
    text.addAttribute(.font, value: font, range: NSRange(location: 0, length: text.length))
    if label.attributedText != text { label.attributedText = text }
    return ceil(text.size().width)
  }

  /** Lies at `frame` in the row, with its name and its progress `text` wide in the middle. */
  func place(_ frame: CGRect, text: CGFloat) {
    self.frame = frame
    let start = (frame.width - text) / 2
    let room = mark.progress == nil ? 0 : min(PillBar.markRoom, text)
    let size = ProgressMark.size
    mark.frame = CGRect(x: start, y: (frame.height - size) / 2, width: size, height: size)
    label.frame = CGRect(x: start + room, y: 0, width: text - room, height: frame.height)
  }

  override func accessibilityActivate() -> Bool {
    activate()
    return true
  }
}

/**
 * Where the lens is, how much larger it shows names, and how much of its glass shows, which is
 * its alpha. UIKit's springs move these, and the lens is drawn from where they are each frame.
 * It draws nothing itself.
 */
private final class Place: UIView {
  private let power = UIView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    addSubview(power)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** How much larger the lens shows names now, also in the middle of a spring. */
  var zoom: CGFloat { (power.layer.presentation() ?? power.layer).affineTransform().a }

  func resize(_ size: CGSize) {
    bounds.size = size
  }

  func magnify(_ scale: CGFloat) {
    power.transform = CGAffineTransform(scaleX: scale, y: scale)
  }
}

/** The mask that fades the row at an end with pills past it. */
private final class Edges: UIView {
  private let start = Gradient(from: 0, to: 1)
  private let end = Gradient(from: 1, to: 0)
  /** Over each fade, and as solid as the fade is weak. */
  private let startCover = UIView()
  private let endCover = UIView()
  private let middle = UIView()

  init() {
    let width: CGFloat = 100
    let fade: CGFloat = 14
    super.init(frame: CGRect(x: 0, y: 0, width: width, height: 10))
    let left = CGRect(x: 0, y: 0, width: fade, height: 10)
    let right = CGRect(x: width - fade, y: 0, width: fade, height: 10)
    for view in [start, startCover] {
      view.frame = left
      view.autoresizingMask = [.flexibleRightMargin, .flexibleHeight]
    }
    for view in [end, endCover] {
      view.frame = right
      view.autoresizingMask = [.flexibleLeftMargin, .flexibleHeight]
    }
    middle.frame = CGRect(x: fade, y: 0, width: width - 2 * fade, height: 10)
    middle.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    for view in [startCover, endCover, middle] { view.backgroundColor = .black }
    for view in [start, end, startCover, endCover, middle] { addSubview(view) }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** How strong each fade is, from 0 for none to 1. */
  func fade(start: CGFloat, end: CGFloat) {
    startCover.alpha = 1 - start
    endCover.alpha = 1 - end
  }

  private final class Gradient: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }

    init(from: CGFloat, to: CGFloat) {
      super.init(frame: .zero)
      guard let layer = layer as? CAGradientLayer else { return }
      layer.colors = [from, to].map { UIColor.black.withAlphaComponent($0).cgColor }
      layer.startPoint = CGPoint(x: 0, y: 0.5)
      layer.endPoint = CGPoint(x: 1, y: 0.5)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
      fatalError("init(coder:) has not been implemented")
    }
  }
}

/** A round glass button beside the capsule. */
private final class SideButton: UIView {
  private let button = UIButton(configuration: .glass())
  private let place = TapUnderSheet()
  var onTap: () -> Void = {}

  var side: PillBar.Side? {
    didSet {
      guard side != oldValue else { return }
      isHidden = side == nil
      guard let side else { return place.removeFromSuperview() }
      var look = UIButton.Configuration.glass()
      look.image = UIImage(systemName: side.symbol)
      look.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(
        pointSize: 20, weight: .medium, scale: .medium)
      look.cornerStyle = .capsule
      look.contentInsets = .zero
      button.configuration = look
      button.accessibilityLabel = side.label
      button.isEnabled = !side.disabled
      if side.underSheet && !side.disabled {
        insertSubview(place, at: 0)
      } else {
        place.removeFromSuperview()
      }
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isHidden = true
    addSubview(button)
    button.addAction(UIAction { [weak self] _ in self?.onTap() }, for: .primaryActionTriggered)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // The glass is a point inside the button's place all round, as SwiftUI's glass button is.
    for view in [place, button] { view.frame = bounds.insetBy(dx: 1, dy: 1) }
  }
}

/**
 * A pill's progress, in the system's own marks: a ring that fills for work that says how far it
 * has come, the activity indicator for work that does not, and symbols for an error or a pause.
 * The colors are Desktop's: busy work in the tint, an error in red, a pause quiet.
 */
private final class ProgressMark: UIView {
  static let size: CGFloat = 13

  var progress: PillBar.Progress? {
    didSet {
      guard progress != oldValue else { return }
      update()
    }
  }

  private let spinner = UIActivityIndicatorView(style: .medium)
  private let symbol = UIImageView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    isUserInteractionEnabled = false
    contentMode = .redraw
    spinner.hidesWhenStopped = true
    spinner.color = .secondaryLabel
    addSubview(spinner)
    symbol.contentMode = .center
    symbol.preferredSymbolConfiguration = UIImage.SymbolConfiguration(
      pointSize: Self.size - 2, weight: .semibold)
    addSubview(symbol)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    symbol.frame = bounds
    // The indicator draws at its own size, so it is scaled down to the mark's.
    let natural = spinner.intrinsicContentSize
    spinner.bounds = CGRect(origin: .zero, size: natural)
    spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
    let scale = natural.width > 0 ? bounds.width / natural.width : 1
    spinner.transform = CGAffineTransform(scaleX: scale, y: scale)
  }

  private func update() {
    switch progress {
    case .indeterminate: spinner.startAnimating()
    default: spinner.stopAnimating()
    }
    switch progress {
    case .error:
      symbol.image = UIImage(systemName: "exclamationmark.triangle.fill")
      symbol.tintColor = .systemRed
    case .paused:
      symbol.image = UIImage(systemName: "pause.fill")
      symbol.tintColor = .secondaryLabel
    default:
      symbol.image = nil
    }
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    guard case .busy(let done) = progress else { return }
    let width: CGFloat = 2
    let ring = bounds.insetBy(dx: width / 2, dy: width / 2)
    let track = UIBezierPath(ovalIn: ring)
    track.lineWidth = width
    UIColor.tertiaryLabel.setStroke()
    track.stroke()
    let center = CGPoint(x: ring.midX, y: ring.midY)
    let start = -CGFloat.pi / 2
    let arc = UIBezierPath(
      arcCenter: center, radius: ring.width / 2, startAngle: start,
      endAngle: start + 2 * .pi * min(max(done, 0), 1), clockwise: true)
    arc.lineWidth = width
    arc.lineCapStyle = .round
    tintColor.setStroke()
    arc.stroke()
  }
}
