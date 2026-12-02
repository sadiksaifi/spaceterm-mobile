import ExpoModulesCore
import ExpoUI
import SwiftUI

struct Pill: Record {
  @Field var key: String = ""
  @Field var name: String = ""
}

/** A round glass button beside the pills. */
struct BarButton: Record {
  @Field var systemImage: String = ""
  @Field var label: String = ""
  @Field var disabled: Bool = false
  /** Whether a tap on its place counts while a sheet on its way down still covers it. */
  @Field var underSheet: Bool = false
}

final class PillBarProps: UIBaseViewProps {
  @Field var pills: [Pill] = []
  /** What the pills are of. Those of another row come in placed, not moving from this row's. */
  @Field var row: String = ""
  @Field var selected: String = ""
  @Field var leading: BarButton?
  @Field var trailing: BarButton?
  /** The bar's distance from the bottom edge and from the sides. */
  @Field var bottom: CGFloat = 0
  @Field var side: CGFloat = 0
  var onSelect = EventDispatcher()
  var onReselect = EventDispatcher()
  var onLeading = EventDispatcher()
  var onTrailing = EventDispatcher()
}

/**
 * Pills in a glass capsule, one of them highlighted, between optional round buttons. The pills
 * share the width when every name fits its share; otherwise each takes its name's width and the
 * row scrolls. A long name is cut short so that, at rest, the pills beside any pill still show. A
 * tap moves the highlight to a pill, and a tap on the selected pill reports a reselect of it. Under a
 * finger the highlight lifts at once into a glass lens over the names, which floats on the capsule's
 * glass, bends the names under its rim, and stands past the capsule on every side, and the capsule
 * takes the buttons' room. A drag moves the lens with the finger over the row, and a finger near
 * either side of the capsule scrolls the row toward that side. The lens takes the width of the name
 * under it, and the pill under it is picked and centered when the finger lifts.
 */
struct PillBarView: ExpoSwiftUI.View {
  @ObservedObject var props: PillBarProps

  /** The highlight sits this far inside the capsule. */
  private static let inset: CGFloat = 6
  /** An edge with pills past it fades over this width. */
  private static let fade: CGFloat = 14
  /** How far the held lens stands past the capsule, at its top and bottom and at either end. */
  private static let overhang: CGFloat = 5
  /** The lens's rim, where the glass bends the names under it rather than showing them sharp. */
  private static let rim: CGFloat = 7
  /** How much the held lens outgrows the highlight in each direction: it fills the capsule's
   * height and stands `overhang` past it. */
  private static let lift: CGFloat = 2 * (inset + overhang)
  /** The buttons' diameter, the capsule's height. */
  private static let height: CGFloat = 48
  /** The space between a button and the capsule. */
  private static let gap: CGFloat = 12
  private static let motion = Animation.spring(response: 0.34, dampingFraction: 0.78)
  /** The lens's growth out of the fill, quicker and springier than the bar's other motion. */
  private static let rise = Animation.spring(response: 0.26, dampingFraction: 0.66)
  /** The fill gives way to the lens this quickly, so the highlight never goes away. */
  private static let swap = Animation.easeOut(duration: 0.08)
  /** The lens gives way to the fill once it has shrunk onto the picked pill. */
  private static let settle = Animation.easeInOut(duration: 0.14).delay(0.16)
  private static let row = "pills"
  private static let capsuleSpace = "capsule"
  /** How much of the pills beside the widest pill shows at rest, on each side of it. */
  private static let peek: CGFloat = 44
  /** Near this distance from either side of the capsule, a held finger scrolls the row. */
  private static let edge: CGFloat = 44
  /** How fast the row scrolls with the finger at the capsule's side, in points a second. */
  private static let speed: CGFloat = 520
  /** A touch that moves less than this is a tap. */
  private static let tap: CGFloat = 10

  /** Each pill's frame in the row. */
  @State private var frames: [String: CGRect] = [:]
  /** The row's left edge in the capsule, which moves as the row scrolls. */
  @State private var rowLeft: CGFloat = 0
  /** Each pill's width with its whole name, before the row shares or cuts it. */
  @State private var naturals: [String: CGFloat] = [:]
  /** A pill a tap or a drag picked, highlighted until `selected` follows. */
  @State private var picked: String?
  /** A drag of the highlight, which the system clears when the gesture ends or is cancelled. */
  @GestureState(resetTransaction: Transaction(animation: PillBarView.motion))
  private var touch: Touch?
  /** Whether the touch now has moved `tap` or farther, cleared when it ends or is cancelled. */
  @GestureState private var movedNow = false
  /**
   * `movedNow` as the touch's last change left it, for its end, where `movedNow` is already
   * cleared. Each touch's first change sets it, so a cancelled touch does not carry over.
   */
  @State private var moved = false
  @State private var width: CGFloat = 0
  /** The row's width at rest, before a held capsule takes the buttons' room. */
  @State private var rest: CGFloat = 0
  /** The row's left edge on screen. */
  @State private var left: CGFloat = 0
  /** How far a held finger near a side scrolled the row. */
  @State private var scrolled: CGFloat = 0
  @State private var past = Past()
  /** The row's scroll position, which a drag moves to bring far pills within the finger's reach. */
  @State private var position = ScrollPosition(idType: String.self)
  /** Counts the lifts of the lens, each of which centers the pill it rests on. */
  @State private var lifts = 0

  private struct Drag: Equatable {
    /** The point of the row under the lens. */
    var middle: CGFloat
    /** The lens's width, between those of the names on either side of `middle`. */
    var width: CGFloat
    /** The pill whose middle is nearest `middle`. */
    var over: String
    /** The row's scroll offset, which puts the lens under the finger. */
    var offset: CGFloat
    /** The point of the row at the capsule's left edge. */
    var left: CGFloat
  }

  /** Where a finger came down and where it is, on screen. */
  private struct Touch: Equatable {
    var start: CGFloat
    var now: CGFloat
  }

  /** The held lens, from the drag and the row as it is laid out now, so it stays under the finger
   * as the capsule widens. */
  private var drag: Drag? {
    touch.flatMap(lens(from:))
  }

  private struct Past: Equatable {
    var start = false
    var end = false
  }

  /** The pill the highlight rests on, which a drag starts from. A pick of a pill that is gone
   * falls back to the selection. */
  private var resting: String {
    guard let picked, props.pills.contains(where: { $0.key == picked }) else {
      return props.selected
    }
    return picked
  }

  var body: some View {
    let held = drag != nil
    return HStack(spacing: 0) {
      if let leading = props.leading {
        button(leading) { props.onLeading() }
          .frame(width: held ? 0 : Self.height + Self.gap, alignment: .leading)
          .offset(x: held ? -(Self.height + Self.gap) : 0)
          .opacity(held ? 0 : 1)
      }
      // The buttons stay as the row changes, so a touch on one lasts through the change.
      capsule.id(props.row)
      if let trailing = props.trailing {
        button(trailing) { props.onTrailing() }
          .frame(width: held ? 0 : Self.height + Self.gap, alignment: .trailing)
          .offset(x: held ? Self.height + Self.gap : 0)
          .opacity(held ? 0 : 1)
      }
    }
    .animation(Self.motion, value: held)
    .onChange(of: props.pills.map(\.key)) { _, keys in
      frames = frames.filter { keys.contains($0.key) }
      naturals = naturals.filter { keys.contains($0.key) }
    }
    .onChange(of: props.row) {
      picked = nil
      position = ScrollPosition(idType: String.self)
    }
    .frame(maxWidth: .infinity)
    .frame(height: Self.height)
    .padding(.horizontal, props.side)
    .padding(.bottom, props.bottom)
  }

  /** A held capsule takes the buttons' room, so they slide off to the sides. */
  private func button(_ button: BarButton, action: @escaping () -> Void) -> some View {
    // An icon-only label names the control, so the symbol is not read as a second element.
    let icon = Label(button.label, systemImage: button.systemImage)
      .labelStyle(.iconOnly)
      .font(.system(size: 20, weight: .medium))
      .frame(width: Self.height - 16, height: Self.height - 16)
    return Button(action: action) { icon }
      .buttonStyle(.glass)
      .buttonBorderShape(.circle)
      .disabled(button.disabled)
      .frame(width: Self.height, height: Self.height)
      .background {
        if button.underSheet && !button.disabled { TapUnderSheet() }
      }
  }

  private var capsule: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal) {
        PillsLayout(width: width - 2 * Self.inset, widest: widest) {
          ForEach(props.pills, id: \.key) { pill in
            pillView(pill)
          }
        }
        .background(alignment: .topLeading) { fill }
        // The row draws past the scroll view, so the names and the fill are cut to the capsule
        // here, and the lens over them is not.
        .mask(alignment: .topLeading) { window }
        .overlay(alignment: .topLeading) { lens }
        .coordinateSpace(.named(Self.row))
        .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .named(Self.capsuleSpace)).minX }) {
          rowLeft = $0
        }
        .padding(.vertical, Self.inset)
      }
      .scrollClipDisabled()
      .scrollIndicators(.hidden)
      // The inset sits inside the scroll view too, so the first and last pills stay that far from
      // the capsule's ends.
      .contentMargins(.horizontal, Self.inset, for: .scrollContent)
      .scrollPosition($position)
      .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .global) }) { frame in
        width = frame.width
        left = frame.minX
        if touch == nil { rest = frame.width - 2 * Self.inset }
      }
      .onScrollGeometryChange(for: Past.self) { geometry in
        // Half a point of slack, so rounding never fades an edge with nothing past it.
        let visible = geometry.visibleRect
        return Past(start: visible.minX > 0.5, end: visible.maxX < geometry.contentSize.width - 0.5)
      } action: { _, now in
        past = now
      }
      .coordinateSpace(.named(Self.capsuleSpace))
      // A touch on the resting pill lands here, over the scroll view, so the scroll view never
      // holds it back while it waits to see whether the touch scrolls.
      .overlay(alignment: .topLeading) { holdArea }
      // The selected pill stays in view when it first lays out and when other pills change
      // around it, such as a rename that makes the row scroll.
      .onChange(of: frames[props.selected]) { old, _ in
        if old == nil {
          proxy.scrollTo(props.selected, anchor: .center)
        } else {
          withAnimation(Self.motion) { proxy.scrollTo(props.selected, anchor: .center) }
        }
      }
      // The row scrolls with the lens, also as the capsule widens.
      .onChange(of: drag?.offset) { old, _ in follow(animated: old == nil) }
      .onChange(of: touch == nil) { scrolled = 0 }
      .task(id: pushing) {
        guard pushing != 0 else { return }
        while !Task.isCancelled {
          push()
          try? await Task.sleep(for: .milliseconds(16))
        }
      }
      // Centered as far as the ends allow, also when the lens lifts over the pill it came from.
      .onChange(of: lifts) {
        withAnimation(Self.motion) { proxy.scrollTo(resting, anchor: .center) }
      }
      .onChange(of: props.selected) { _, selected in
        withAnimation(Self.motion) {
          picked = nil
          proxy.scrollTo(selected, anchor: .center)
        }
      }
    }
    // The capsule's glass is a layer of its own under the names, so the lens over them shows them
    // bent at its rim. The capsule stays glass while held, as the system's tab bar does.
    .background { Color.clear.glassEffect(.regular, in: .capsule) }
    .sensoryFeedback(.selection, trigger: drag?.over) { old, new in old != nil && new != nil }
  }

  private func label(_ pill: Pill) -> some View {
    Text(pill.name)
      .font(.body)
      // The bar keeps its height, so names stop growing where they would no longer fit it.
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .lineLimit(1)
      .padding(.horizontal, 16)
  }

  private func pillView(_ pill: Pill) -> some View {
    let lit = (drag?.over ?? resting) == pill.key
    let name = label(pill)
      .foregroundStyle(lit ? .primary : .secondary)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .contentShape(.capsule)
      .background {
        label(pill)
          .fixedSize()
          .hidden()
          .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width in
            naturals[pill.key] = width
          }
      }
    return Group {
      if pill.key == resting {
        // A touch goes to the hold area over it, which tells a tap from a drag; the action is
        // VoiceOver's and Full Keyboard Access's activation, which is a tap.
        Button { reselect() } label: { name }
          .buttonStyle(.plain)
      } else {
        Button { pick(pill.key) } label: { name }
          .buttonStyle(.plain)
      }
    }
    .accessibilityAddTraits(pill.key == props.selected ? .isSelected : [])
    .id(pill.key)
    .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(Self.row)) }) { frame in
      frames[pill.key] = frame
    }
  }

  /** The highlight at rest, which gives way to the lens while held. */
  @ViewBuilder
  private var fill: some View {
    if let frame = frames[resting] {
      Capsule()
        .fill(Color(uiColor: .tertiarySystemFill))
        .frame(width: frame.width, height: frame.height)
        .offset(x: frame.minX, y: frame.minY)
        .animation(Self.motion, value: resting)
        .animation(Self.motion, value: frame)
        .opacity(drag == nil ? 1 : 0)
        .animation(drag == nil ? Self.settle : Self.swap, value: drag == nil)
    }
  }

  /** The capsule, in the row's space wherever the row has scrolled, with its ends faded where
   * pills go on past them. It reads the capsule as each frame draws, so it keeps up with the row's
   * scroll and with the capsule's width as the buttons slide in and out. */
  private var window: some View {
    let laid = max(width, 1)
    return edges
      .frame(width: laid, height: Self.height)
      .clipShape(.capsule)
      .visualEffect { content, proxy in
        let capsule = proxy.bounds(of: .named(PillBarView.capsuleSpace)) ?? .zero
        return content
          .scaleEffect(x: capsule.width / laid, y: 1, anchor: .topLeading)
          .offset(x: capsule.minX, y: capsule.minY)
      }
  }

  /** Where a touch lifts the lens: over the resting pill, above the scroll view. */
  @ViewBuilder
  private var holdArea: some View {
    if let frame = frames[resting] {
      Color.clear
        .contentShape(.capsule)
        .frame(width: frame.width, height: frame.height)
        .offset(x: rowLeft + frame.minX, y: Self.inset + frame.minY)
        .gesture(slide)
        .accessibilityHidden(true)
    }
  }

  /** The held highlight: glass over the names, growing out of the fill past the capsule on every
   * side. The names show sharp inside its rim and bent under it. */
  @ViewBuilder
  private var lens: some View {
    if let frame = frames[resting] {
      let grow = drag == nil ? 0 : Self.lift
      let width = (drag?.width ?? frame.width) + grow
      let height = frame.height + grow
      let half = width / 2
      let middle = drag?.middle ?? frame.midX
      let left = middle - half
      let top = frame.midY - height / 2
      ZStack(alignment: .topLeading) {
        Capsule()
          .fill(.clear)
          .glassEffect(.clear, in: .capsule)
          .frame(width: width, height: height)
          .offset(x: left, y: top)
          .visualEffect { content, proxy in
            content.offset(x: PillBarView.pin(left, width: width, in: proxy))
          }
        // Glass blurs what it covers, so the names show again on top of it, sharp, inside the rim.
        // As tall as the row, since the grown glass beside it makes the stack taller.
        names
          .frame(height: frame.height)
          .mask(alignment: .topLeading) {
            Capsule()
              .frame(width: max(width - 2 * Self.rim, 0), height: max(height - 2 * Self.rim, 0))
              .offset(x: left + Self.rim, y: top + Self.rim)
              .visualEffect { content, proxy in
                content.offset(x: PillBarView.pin(left, width: width, in: proxy))
              }
          }
      }
      .animation(Self.rise, value: drag == nil)
      .opacity(drag == nil ? 0 : 1)
      .animation(drag == nil ? Self.settle : Self.swap, value: drag == nil)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }

  /**
   * How far to move a lens `width` wide at `left` of the row so it stands past neither end of the
   * capsule by more than the overhang. The proxy is that of a view laid out at the row's origin,
   * since an offset leaves layout where it was. It reads the capsule as each frame draws, so the
   * lens keeps inside it as it widens, narrows, and scrolls.
   */
  nonisolated private static func pin(_ left: CGFloat, width: CGFloat, in proxy: GeometryProxy)
    -> CGFloat
  {
    guard let capsule = proxy.bounds(of: .named(capsuleSpace)) else { return 0 }
    let low = capsule.minX - overhang
    let high = capsule.maxX + overhang - width
    return high < low ? 0 : min(max(left, low), high) - left
  }

  /** The names as the row lays them out, for the lens to show over the row's own. */
  private var names: some View {
    PillsLayout(width: width - 2 * Self.inset, widest: widest) {
      ForEach(props.pills, id: \.key) { pill in
        label(pill)
          .foregroundStyle((drag?.over ?? resting) == pill.key ? .primary : .secondary)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
  }

  private var edges: some View {
    HStack(spacing: 0) {
      LinearGradient(colors: [.clear, .black], startPoint: .leading, endPoint: .trailing)
        .frame(width: past.start ? Self.fade : 0)
      Color.black
      LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
        .frame(width: past.end ? Self.fade : 0)
    }
  }

  private var slide: some Gesture {
    // Global, so the row scrolling under the finger does not move it in the gesture's space.
    DragGesture(minimumDistance: 0, coordinateSpace: .global)
      .updating($touch) { value, touch, transaction in
        // The bar and the highlight trade glass with the same motion they trade back with.
        if touch == nil { transaction.animation = Self.motion }
        touch = Touch(start: value.startLocation.x, now: value.location.x)
      }
      .updating($movedNow) { value, movedNow, _ in
        if Self.travelled(value) { movedNow = true }
      }
      .onChanged { value in
        let now = movedNow || Self.travelled(value)
        if moved != now { moved = now }
      }
      .onEnded { value in
        // A tap on the highlighted pill is its own event; a drag, even back to the pill, is not.
        let dragged = moved || Self.travelled(value)
        moved = false
        if !dragged {
          reselect()
          return
        }
        let touch = Touch(start: value.startLocation.x, now: value.location.x)
        guard let over = lens(from: touch)?.over else { return }
        pick(over)
        lifts += 1
      }
  }

  private static func travelled(_ value: DragGesture.Value) -> Bool {
    abs(value.translation.width) >= tap || abs(value.translation.height) >= tap
  }

  private func pick(_ key: String) {
    guard key != resting else { return }
    withAnimation(Self.motion) { picked = key }
    props.onSelect(["key": key])
  }

  /**
   * A tap on the highlighted pill reselects it once it is the selected one. On a pill picked a
   * moment ago, which `selected` has yet to follow, the tap is nothing: the pill is not selected
   * yet, and it is picked already.
   */
  private func reselect() {
    guard resting == props.selected else { return }
    props.onReselect(["key": resting])
  }

  /**
   * The lens under a finger that came down on the resting pill. The lens starts on that pill and
   * moves as far as the finger and the row do, stopping at the first and last pills, and the row
   * stays put unless `scrolled` moved it. The capsule widens under the finger, so the row keeps the
   * resting pill where the finger came down, as far as the row's ends allow.
   */
  private func lens(from touch: Touch) -> Drag? {
    let placed = props.pills.compactMap { pill in frames[pill.key].map { (pill.key, $0) } }
    guard let row = row(for: touch), let start = frames[resting], let first = placed.first,
      let last = placed.last
    else {
      return nil
    }
    let still = min(max(row.base, 0), row.end)
    let offset = min(max(row.base + scrolled, 0), row.end)
    // From the pill's middle, not the finger's point of the row: at the row's ends the row cannot
    // keep the pill under the finger, and a finger that has not moved stays on its pill.
    let moved = touch.now - touch.start + offset - still
    let middle = min(max(start.midX + moved, first.1.midX), last.1.midX)
    // The pills whose middles are either side of `middle`, and how far it is from one to the other.
    let after = placed.firstIndex { $0.1.midX >= middle } ?? placed.count - 1
    let (key, frame) = placed[max(after - 1, 0)]
    let (nextKey, next) = placed[after]
    let along = next.midX > frame.midX ? (middle - frame.midX) / (next.midX - frame.midX) : 1
    // As wide as the pill under it will be at rest: the held row is wider, so its pills may share
    // it out more widely than they will once the finger lifts.
    let sizes = restingWidths
    let width = sizes[key] ?? frame.width
    return Drag(
      middle: middle,
      width: width + ((sizes[nextKey] ?? next.width) - width) * along,
      over: along < 0.5 ? key : nextKey,
      offset: offset,
      left: offset - Self.inset
    )
  }

  /** The row's scroll offset that keeps the resting pill where `touch` came down, and the
   * furthest the row scrolls. The offset counts the inset at the start of the row. */
  private func row(for touch: Touch) -> (base: CGFloat, end: CGFloat)? {
    guard let start = frames[resting] else { return nil }
    let end = max((frames.values.map(\.maxX).max() ?? 0) + 2 * Self.inset - width, 0)
    return (start.midX + Self.inset - (touch.start - left), end)
  }

  /** Each pill's width in the row at rest. */
  private var restingWidths: [String: CGFloat] {
    let keys = props.pills.map(\.key)
    guard keys.allSatisfy({ naturals[$0] != nil }) else { return [:] }
    let widths = PillsLayout.widths(keys.map { naturals[$0] ?? 0 }, width: rest, widest: widest)
    return Dictionary(uniqueKeysWithValues: zip(keys, widths))
  }

  /** The widest a pill grows: the row at rest less a peek of a pill on each side, so the pills
   * keep their widths while held. Never under half the row, so a narrow one still shows a name. */
  private var widest: CGFloat {
    props.pills.count > 1 ? max(rest - 2 * Self.peek, rest / 2) : .infinity
  }

  /** The side the row scrolls toward while held, -1 for the left and 1 for the right: that of a
   * finger near a side of the capsule, or of the pill under the lens while that side of it is out
   * of view. */
  private var pushing: Int {
    guard let touch, let drag, let over = frames[drag.over], width > Self.edge * 2 else { return 0 }
    let shown = touch.now - left
    if shown < Self.edge || over.minX < drag.left - 0.5 && shown < width / 2 { return -1 }
    if shown > width - Self.edge || over.maxX > drag.left + width + 0.5 && shown > width / 2 {
      return 1
    }
    return 0
  }

  /** Scrolls the row one frame toward `pushing`: faster the nearer the finger is to the side,
   * and at least at half speed while the pill under the lens is out of view. */
  private func push() {
    guard let touch, let row = row(for: touch), pushing != 0 else { return }
    let shown = touch.now - left
    let into = pushing < 0 ? Self.edge - shown : shown - (width - Self.edge)
    let step = CGFloat(pushing) * min(max(into / Self.edge, 0.5), 1) * Self.speed / 60
    // Within the row's ends, so moving back from an edge moves the row at once.
    scrolled = min(max(scrolled + step, -row.base), row.end - row.base)
  }

  /** Scrolls the row to keep the point under the lens under the finger. */
  private func follow(animated: Bool) {
    guard let offset = drag?.offset else { return }
    withAnimation(animated ? Self.motion : nil) {
      position.scrollTo(x: offset)
    }
  }
}

/**
 * Pills side by side. They share `width` when each fits its share; otherwise each takes its own
 * width, and one wider than `widest` or `width` is cut to it.
 */
private struct PillsLayout: Layout {
  var width: CGFloat
  var widest: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let height = proposal.height ?? subviews.map { $0.sizeThatFits(.unspecified).height }.max() ?? 0
    return CGSize(width: widths(subviews).reduce(0, +), height: height)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var x = bounds.minX
    for (subview, width) in zip(subviews, widths(subviews)) {
      subview.place(
        at: CGPoint(x: x, y: bounds.minY),
        proposal: ProposedViewSize(width: width, height: bounds.height)
      )
      x += width
    }
  }

  private func widths(_ subviews: Subviews) -> [CGFloat] {
    Self.widths(subviews.map { $0.sizeThatFits(.unspecified).width }, width: width, widest: widest)
  }

  /** The widths of pills whose whole names take `natural`, in a row `width` wide. */
  static func widths(_ natural: [CGFloat], width: CGFloat, widest: CGFloat) -> [CGFloat] {
    guard !natural.isEmpty, width > 0 else { return natural.map { _ in 0 } }
    let share = width / CGFloat(natural.count)
    let cut = natural.map { min($0, widest, width) }
    return cut.allSatisfy { $0 <= share } ? cut.map { _ in share } : cut
  }
}
