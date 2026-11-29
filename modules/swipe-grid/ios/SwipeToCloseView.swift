import ExpoModulesCore
import ExpoUI
import SwiftUI
import UIKit

final class SwipeToCloseProps: UIBaseViewProps {
  /** A card that is off does not move. */
  @Field var enabled: Bool = true
  /** Each new value puts a card that went aside back. */
  @Field var resetToken: Int = 0
  var onSwipe = EventDispatcher()
}

/**
 * A card that a horizontal drag toward the leading edge moves, as a tab card in Safari's tab
 * overview. Let go past `closeFraction` of its width, or flung faster than `flingSpeed`, it
 * slides off the screen, stays there, and reports `onSwipe`; short of that it springs back. A
 * drag that starts toward the trailing edge, or mostly up or down, never moves it, so the scroll
 * view, a sheet's swipe down, and the system's back swipe keep it. The caller puts the card back
 * with a new `resetToken`. Under Reduce Motion the card fades where the finger left it instead of
 * sliding off.
 */
struct SwipeToCloseView: ExpoSwiftUI.View {
  @ObservedObject var props: SwipeToCloseProps
  @Environment(\.layoutDirection) private var layoutDirection
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /** How far the card is toward the leading edge. */
  @State private var lead: CGFloat = 0
  /** The card went aside and waits for `resetToken`. */
  @State private var aside = false
  @State private var width: CGFloat = 0

  private static let closeFraction: CGFloat = 0.4
  /** Points a second toward the leading edge. */
  private static let flingSpeed: CGFloat = 600
  /** A fling back toward the trailing edge this fast keeps the card. */
  private static let keepSpeed: CGFloat = 300
  /** The card slides this many of its widths, which takes it past the edge from either column. */
  private static let away: CGFloat = 2.5
  /** How far a drag past the resting place moves the card, as a share of the drag. */
  private static let resistance: CGFloat = 0.2

  var body: some View {
    ZStack {
      Children()
    }
    // A right-to-left layout mirrors the offset, so the card moves toward its leading edge.
    .offset(x: -lead)
    .opacity(reduceMotion && aside ? 0 : 1)
    .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
    .gesture(
      LeadingPan(
        rightToLeft: layoutDirection == .rightToLeft,
        enabled: props.enabled && !aside,
        onChange: { drag in lead = drag >= 0 ? drag : drag * Self.resistance },
        onEnd: release,
        onCancel: { comeBack(speed: 0) }
      )
    )
    .allowsHitTesting(!aside)
    .accessibilityHidden(aside)
    .onChange(of: props.resetToken) {
      if aside || lead != 0 { comeBack(speed: 0) }
    }
  }

  private func release(drag: CGFloat, speed: CGFloat) {
    let far = drag >= width * Self.closeFraction && speed > -Self.keepSpeed
    let flung = drag > 0 && speed >= Self.flingSpeed
    guard width > 0, far || flung else { return comeBack(speed: speed) }
    if reduceMotion {
      // It fades where the finger left it.
      withAnimation(.easeOut(duration: 0.2)) { aside = true }
    } else {
      let target = width * Self.away
      // The slide starts at the finger's speed.
      let relative = speed / max(target - lead, 1)
      withAnimation(.interpolatingSpring(duration: 0.35, bounce: 0, initialVelocity: relative)) {
        aside = true
        lead = target
      }
    }
    props.onSwipe()
  }

  private func comeBack(speed: CGFloat) {
    if reduceMotion {
      withAnimation(.easeOut(duration: 0.2)) {
        aside = false
        lead = 0
      }
    } else {
      let relative = lead == 0 ? 0 : -speed / lead
      withAnimation(.interpolatingSpring(duration: 0.4, bounce: 0.15, initialVelocity: relative)) {
        aside = false
        lead = 0
      }
    }
  }
}

/**
 * A pan that begins only for a drag mostly along the row and toward the leading edge. A scroll
 * view's pan waits for it to fail, so a drag that starts on a card scrolls only once this pan
 * has seen it is not a swipe.
 */
private struct LeadingPan: UIGestureRecognizerRepresentable {
  var rightToLeft: Bool
  var enabled: Bool
  /** How far the finger is toward the leading edge. */
  var onChange: (CGFloat) -> Void
  /** How far the finger is toward the leading edge, and its speed that way, in points a second. */
  var onEnd: (CGFloat, CGFloat) -> Void
  var onCancel: () -> Void

  func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
    Coordinator()
  }

  func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
    let pan = UIPanGestureRecognizer()
    pan.maximumNumberOfTouches = 1
    pan.delegate = context.coordinator
    return pan
  }

  func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
    context.coordinator.rightToLeft = rightToLeft
    context.coordinator.enabled = enabled
  }

  func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
    let toward: CGFloat = rightToLeft ? 1 : -1
    let drag = recognizer.translation(in: recognizer.view).x * toward
    let speed = recognizer.velocity(in: recognizer.view).x * toward
    switch recognizer.state {
    case .began, .changed: onChange(drag)
    case .ended: onEnd(drag, speed)
    case .cancelled, .failed: onCancel()
    default: break
    }
  }

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    var rightToLeft = false
    var enabled = true

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
      guard enabled, let pan = recognizer as? UIPanGestureRecognizer else { return false }
      let moved = pan.translation(in: pan.view)
      // A pan that begins with no movement yet reads its direction from the speed.
      let step = moved == .zero ? pan.velocity(in: pan.view) : moved
      let towardLeading = rightToLeft ? step.x > 0 : step.x < 0
      return towardLeading && abs(step.x) > abs(step.y)
    }

    func gestureRecognizer(
      _ recognizer: UIGestureRecognizer,
      shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
      guard let scroll = other.view as? UIScrollView else { return false }
      return other === scroll.panGestureRecognizer
    }
  }
}

/** A VoiceOver action, named `label`, that reports itself as `type`. */
struct CloseActionModifier: ViewModifier, Record {
  static let type = "spaceTermCloseAction"

  @Field var label: String = ""
  var eventDispatcher: EventDispatcher?

  init() {}

  init(from params: Dict, appContext: AppContext, eventDispatcher: EventDispatcher) throws {
    try self = .init(from: params, appContext: appContext)
    self.eventDispatcher = eventDispatcher
  }

  func body(content: Content) -> some View {
    content.accessibilityAction(named: Text(label)) {
      eventDispatcher?([Self.type: [:]])
    }
  }
}
