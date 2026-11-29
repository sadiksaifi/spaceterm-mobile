import ExpoModulesCore
import ExpoUI
import SwiftUI
import UIKit

final class SwipeToCloseProps: UIBaseViewProps {
  /** A card that is off does not move. */
  @Field var enabled: Bool = true
  /** Each new value puts a card that went aside back. */
  @Field var resetToken: Int = 0
  /** Aside, the card keeps its place, so the other cards stay until it leaves the list. */
  @Field var keepsPlace: Bool = false
  /** Which card this is. A new value starts the card at rest. */
  @Field var cardKey: String = ""
  var onSwipe = EventDispatcher()
  var onOff = EventDispatcher()
}

/**
 * A card that a drag to the left picks up and closes, as a tab card in Safari's tab overview. As
 * the drag starts the card grows a little, casts a shadow and draws above its neighbors; it follows
 * the finger sideways and drifts a little up or down with it. Let go past `closeFraction` of its
 * width, or flung faster than `flingSpeed`, it reports `onSwipe` at once, slides off the screen,
 * and stays there. Once it is off, it reports `onOff` and the cards after it close up, unless it
 * `keepsPlace`. The caller keeps the card until `onOff`, so a close the Machine answers fast cannot
 * cut the slide short. Short of that it springs back and settles in the same spring, and a drag
 * that catches it on the way picks it up where it is drawn. A drag that starts to the right, or
 * mostly up or down, never moves it, so the scroll view, a sheet's swipe down, and the system's
 * back swipe keep it. The caller puts the card back with a new `resetToken`. Under Reduce Motion
 * the card neither grows nor drifts, and it fades where the finger left it instead of sliding off.
 */
struct SwipeToCloseView: ExpoSwiftUI.View {
  @ObservedObject var props: SwipeToCloseProps
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /** How far the card is to the left. */
  @State private var lead: CGFloat = 0
  /** How far the card is below its place. */
  @State private var drift: CGFloat = 0
  /** The card is picked up. */
  @State private var lifted = false
  /** The card draws above its neighbors, from when it is picked up until it settles. */
  @State private var raised = false
  /** The card went aside and waits for `resetToken`. */
  @State private var aside = false
  /** The card went aside and is off the screen, or faded out. */
  @State private var off = false
  @State private var width: CGFloat = 0
  /** Where the card's right edge rests, in the window, from which it is off once it passes x 0. */
  @State private var right: CGFloat = 0
  /** Counts the card's motions, so a motion that was replaced does nothing when it ends. */
  @State private var motion = 0
  /** Where the card is drawn, and where the drag under way started. Read, never drawn. */
  @State private var drawn = Drawn()

  private static let closeFraction: CGFloat = 0.4
  /** Points a second to the left. */
  private static let flingSpeed: CGFloat = 600
  /** A fling back to the right this fast keeps the card. */
  private static let keepSpeed: CGFloat = 300
  /** The card slides this many of its widths, which takes it past the edge from either column. */
  private static let away: CGFloat = 2.5
  /** How far a drag past the resting place moves the card, as a share of the drag. */
  private static let resistance: CGFloat = 0.2
  /** How far the lifted card's shadow reaches past its edge. */
  private static let shadowReach: CGFloat = 16
  /** Measured from Safari's tab overview: a picked-up card is 9% larger. */
  private static let liftScale: CGFloat = 1.09
  /** Measured from Safari's tab overview: the card is fully picked up about 85 ms into the drag. */
  private static let lift = Animation.spring(duration: 0.12, bounce: 0)
  /** The most the card drifts up or down, and the share of the finger's movement it starts at. */
  private static let driftLimit: CGFloat = 40
  private static let driftShare: CGFloat = 0.4

  var body: some View {
    ZStack {
      Children()
    }
    .scaleEffect(lifted && !reduceMotion ? Self.liftScale : 1)
    .shadow(color: .black.opacity(lifted ? 0.3 : 0), radius: Self.shadowReach, y: 8)
    .modifier(Offsetting(lead: lead, drift: reduceMotion ? 0 : drift, drawn: drawn))
    .opacity(reduceMotion && aside ? 0 : 1)
    .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
    .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).maxX }) { right = $0 }
    .gesture(
      LeftPan(
        enabled: props.enabled && !aside,
        onBegin: pickUp,
        onChange: follow,
        onEnd: { left, speed in release(left: drawn.startLeft + left, speed: speed) },
        onCancel: { comeBack(speed: 0) }
      )
    )
    .allowsHitTesting(!aside)
    .accessibilityHidden(aside)
    .onChange(of: props.resetToken) {
      if aside || lead != 0 { comeBack(speed: 0) }
    }
    // React Native reuses a native view for another card, sometimes in the update that removes
    // the old one, and SwiftUI then keeps the old card's state for the new card.
    .onChange(of: props.cardKey) { rest() }
    .preference(
      key: SwipeSlotKey.self,
      value: SwipeSlotState(raised: raised, leaving: off && !props.keepsPlace)
    )
  }

  /**
   * Picks the card up where it is drawn, which is short of its place while it springs back, so
   * the drag goes on from there.
   */
  private func pickUp() {
    motion += 1
    raised = true
    drawn.startLeft = drawn.lead >= 0 ? drawn.lead : drawn.lead / Self.resistance
    let share = min(max(drawn.drift / Self.driftLimit, -0.99), 0.99)
    drawn.startDown = atanh(share) * Self.driftLimit / Self.driftShare
    withAnimation(Self.lift) { lifted = true }
  }

  /** Follows the finger, `left` to the left and `down` down since the drag began. */
  private func follow(left: CGFloat, down: CGFloat) {
    let finger = drawn.startLeft + left
    lead = finger >= 0 ? finger : finger * Self.resistance
    drift = Self.driftLimit * tanh((drawn.startDown + down) * Self.driftShare / Self.driftLimit)
  }

  private func release(left: CGFloat, speed: CGFloat) {
    let far = left >= width * Self.closeFraction && speed > -Self.keepSpeed
    let flung = left > 0 && speed >= Self.flingSpeed
    guard width > 0, far || flung else { return comeBack(speed: speed) }
    motion += 1
    let mine = motion
    // Sent while the card is surely mounted, as switching Workspaces or closing the sheet can
    // remove it before its slide ends.
    props.onSwipe()
    // Measured from Safari's tab overview: the other cards move within a few frames of the card
    // leaving the screen.
    let gone = {
      guard motion == mine, !off else { return }
      off = true
      props.onOff()
    }
    if reduceMotion {
      // It fades where the finger left it.
      withAnimation(.easeOut(duration: 0.2)) { aside = true } completion: { gone() }
    } else {
      let target = width * Self.away
      // The spring's tail runs long after the card has left, so the card reports leaving from the
      // frame that draws it past the edge, and the completion only backs that up.
      drawn.offAt = right + width * (Self.liftScale - 1) / 2 + Self.shadowReach
      drawn.onOff = gone
      // The slide starts at the finger's speed.
      let relative = speed / max(target - lead, 1)
      withAnimation(.interpolatingSpring(duration: 0.35, bounce: 0, initialVelocity: relative)) {
        aside = true
        lead = target
      } completion: {
        gone()
      }
    }
  }

  /** Puts the card at its place, not lifted and not aside, at once. */
  private func rest() {
    motion += 1
    drawn.offAt = nil
    drawn.onOff = nil
    var still = Transaction()
    still.disablesAnimations = true
    withTransaction(still) {
      lead = 0
      drift = 0
      lifted = false
      raised = false
      aside = false
      off = false
    }
  }

  private func comeBack(speed: CGFloat) {
    motion += 1
    let mine = motion
    off = false
    drawn.offAt = nil
    drawn.onOff = nil
    let settled = {
      if motion == mine { raised = false }
    }
    if reduceMotion {
      if aside {
        // It faded out where the finger left it, so it fades back in at its place.
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
          lead = 0
          drift = 0
        }
      }
      withAnimation(.easeOut(duration: 0.2)) {
        aside = false
        lead = 0
        drift = 0
        lifted = false
      } completion: {
        settled()
      }
    } else {
      let relative = lead == 0 ? 0 : -speed / lead
      withAnimation(.interpolatingSpring(duration: 0.4, bounce: 0.15, initialVelocity: relative)) {
        aside = false
        lead = 0
        drift = 0
        lifted = false
      } completion: {
        settled()
      }
    }
  }
}

/**
 * Where the card is drawn, frame by frame, and where the drag under way started, in finger terms.
 * `onOff` runs once, from the first frame that draws the card `offAt` or further to the left.
 */
private final class Drawn {
  var lead: CGFloat = 0
  var drift: CGFloat = 0
  var startLeft: CGFloat = 0
  var startDown: CGFloat = 0
  var offAt: CGFloat?
  var onOff: (() -> Void)?
}

/** Offsets the card, notes where each frame of an animation draws it, and runs `onOff`. */
private struct Offsetting: ViewModifier, Animatable {
  var lead: CGFloat
  var drift: CGFloat
  let drawn: Drawn

  var animatableData: AnimatablePair<CGFloat, CGFloat> {
    get { AnimatablePair(lead, drift) }
    set {
      lead = newValue.first
      drift = newValue.second
    }
  }

  func body(content: Content) -> some View {
    drawn.lead = lead
    drawn.drift = drift
    if let at = drawn.offAt, lead >= at, let then = drawn.onOff {
      drawn.offAt = nil
      drawn.onOff = nil
      // State changes wait until this frame is drawn.
      DispatchQueue.main.async(execute: then)
    }
    return content.offset(x: -lead, y: drift)
  }
}

/**
 * A pan that begins only for a drag mostly sideways and to the left. A scroll view's pan waits for
 * it to fail, so a drag that starts on a card scrolls only once this pan has seen it is not a
 * swipe.
 */
private struct LeftPan: UIGestureRecognizerRepresentable {
  var enabled: Bool
  var onBegin: () -> Void
  /** How far the finger is to the left, and how far down. */
  var onChange: (CGFloat, CGFloat) -> Void
  /** How far the finger is to the left, and its speed that way, in points a second. */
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
    context.coordinator.enabled = enabled
  }

  func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
    let moved = recognizer.translation(in: recognizer.view)
    let speed = -recognizer.velocity(in: recognizer.view).x
    switch recognizer.state {
    case .began:
      onBegin()
      onChange(-moved.x, moved.y)
    case .changed: onChange(-moved.x, moved.y)
    case .ended: onEnd(-moved.x, speed)
    case .cancelled, .failed: onCancel()
    default: break
    }
  }

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    var enabled = true

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
      guard enabled, let pan = recognizer as? UIPanGestureRecognizer else { return false }
      let moved = pan.translation(in: pan.view)
      // A pan that begins with no movement yet reads its direction from the speed.
      let step = moved == .zero ? pan.velocity(in: pan.view) : moved
      return step.x < 0 && abs(step.x) > abs(step.y)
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

/**
 * The card as one VoiceOver element: a button named `label`, whose default action reports `open`,
 * with an action named `closeLabel` that reports `close`, the swipe's twin.
 */
struct CardAccessibilityModifier: ViewModifier, Record {
  static let type = "spaceTermCardAccessibility"

  @Field var label: String = ""
  @Field var closeLabel: String = ""
  var eventDispatcher: EventDispatcher?

  init() {}

  init(from params: Dict, appContext: AppContext, eventDispatcher: EventDispatcher) throws {
    try self = .init(from: params, appContext: appContext)
    self.eventDispatcher = eventDispatcher
  }

  func body(content: Content) -> some View {
    content
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(label))
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { report("open") }
      .accessibilityAction(named: Text(closeLabel)) { report("close") }
  }

  private func report(_ action: String) {
    eventDispatcher?([Self.type: ["action": action]])
  }
}
