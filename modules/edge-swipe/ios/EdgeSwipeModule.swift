import ExpoModulesCore
import RNScreens
import UIKit
import UIKit.UIGestureRecognizerSubclass

public class EdgeSwipeModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermEdgeSwipe")

    View(EdgeSwipeView.self) {
      Events("onSwipe")

      Prop("edge") { (view: EdgeSwipeView, edge: Double?) in
        view.edge = edge
      }

      AsyncFunction("hold") { (view: EdgeSwipeView) -> Bool in
        view.hold()
      }.runOnQueue(.main)

      AsyncFunction("finish") { (view: EdgeSwipeView, cancelled: Bool) in
        view.finish(cancelled: cancelled)
      }.runOnQueue(.main)

      AsyncFunction("letGo") { (view: EdgeSwipeView, promise: Promise) in
        view.letGo(promise)
      }.runOnQueue(.main)
    }
  }
}

/**
 * Its children, and a swipe right that starts within `edge` points of the screen's left edge,
 * reported from its start to its end. It decides nothing: what the swipe does is the app's.
 *
 * `hold` starts the pop of the screen this view is in and holds it at its start, with the screen
 * hidden, so the screen under it shows in the window for as long. `finish` ends that pop, or
 * takes it back and shows the screen again. The system's own swipe back moves the screen itself,
 * by the stack's transition; this one is for a screen that leaves by a picture the app draws.
 *
 * `letGo` is for a screen the system does swipe away: it says how that swipe ends as the finger
 * lifts. The stack says a swipe let go short only once the screen is back, half a second later,
 * and one let go far enough only once the screen is gone, most of a second later.
 * On such a screen this view sees the swipe along with the system, and the swipe's end says
 * whether the system took it: the system's zoom takes no swipe whose first move is some 30 points
 * long, which a quick one's is.
 */
class EdgeSwipeView: ExpoView, UIGestureRecognizerDelegate {
  var edge: Double?
  let onSwipe = EventDispatcher()
  private let pan = UIPanGestureRecognizer()
  private let fingers = Fingers()
  /// The stack whose pop this view holds, and the screen's view it hides meanwhile.
  private weak var held: RNSScreenStackView?
  private weak var unseen: UIView?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    pan.addTarget(self, action: #selector(swiped))
    pan.maximumNumberOfTouches = 1
    pan.delegate = self
    addGestureRecognizer(pan)
    fingers.cancelsTouchesInView = false
    fingers.delaysTouchesEnded = false
    addGestureRecognizer(fingers)
  }

  func hold() -> Bool {
    guard held == nil, let stack = stack, let navigation = navigation,
      navigation.viewControllers.count > 1, navigation.transitionCoordinator == nil
    else { return false }
    held = stack
    unseen = navigation.topViewController?.viewIfLoaded
    stack.startScreenTransition()
    unseen?.alpha = 0
    return true
  }

  func finish(cancelled: Bool) {
    if cancelled { unseen?.alpha = 1 }
    unseen = nil
    held?.finishScreenTransition(cancelled)
    held = nil
  }

  /// Resolves as the finger lifts from the stack's interactive transition: whether the swipe was
  /// let go short. `nil` with no transition under way.
  func letGo(_ promise: Promise) {
    guard let coordinator = navigation?.transitionCoordinator else { return promise.resolve(nil) }
    // The system's zoom counts as interactive until it ends, and reports a swipe's end only to
    // those who asked before the finger lifted. Asked after, the transition says how it ended.
    guard coordinator.isInteractive, fingers.down > 0 else {
      return promise.resolve(coordinator.isCancelled)
    }
    var told = false
    let tell = { (context: UIViewControllerTransitionCoordinatorContext) in
      if told { return }
      told = true
      promise.resolve(context.isCancelled)
    }
    coordinator.notifyWhenInteractionChanges(tell)
    // The transition's end says so too, should the swipe's end go unreported.
    coordinator.animate(alongsideTransition: nil, completion: tell)
  }

  // A view taken out of the window can no longer be told to let go of the pop it holds.
  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil, held != nil { finish(cancelled: true) }
  }

  @objc private func swiped() {
    let moved = pan.translation(in: self)
    switch pan.state {
    case .began:
      cancelTouches()
      let now = pan.location(in: self)
      onSwipe(["phase": "start", "x": now.x - moved.x, "y": now.y - moved.y, "dx": moved.x, "dy": moved.y])
    case .changed:
      onSwipe(["phase": "move", "dx": moved.x, "dy": moved.y])
    case .ended, .cancelled, .failed:
      let speed = pan.velocity(in: self)
      onSwipe([
        "phase": "end", "dx": moved.x, "dy": moved.y, "vx": speed.x, "vy": speed.y,
        "cancelled": pan.state != .ended,
        "taken": navigation?.transitionCoordinator?.initiallyInteractive ?? false,
      ])
    default:
      break
    }
  }

  /// Ends the touch for React Native's views, as the stack does for its own swipe back: a press
  /// under the finger would otherwise still end as a tap when the swipe is let go.
  private func cancelTouches() {
    var view: UIView? = self
    while let each = view {
      for recognizer in each.gestureRecognizers ?? []
      where NSStringFromClass(type(of: recognizer)) == "RCTSurfaceTouchHandler" {
        recognizer.isEnabled = false
        recognizer.isEnabled = true
      }
      view = each.superview
    }
  }

  /// The navigation controller of the stack this view's screen is in.
  private var navigation: UINavigationController? {
    var responder: UIResponder? = self
    while let each = responder {
      if let navigation = each as? UINavigationController { return navigation }
      responder = each.next
    }
    return nil
  }

  private var stack: RNSScreenStackView? {
    var view = superview
    while let each = view {
      if let stack = each as? RNSScreenStackView { return stack }
      view = each.superview
    }
    return nil
  }

  // MARK: UIGestureRecognizerDelegate

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let edge = edge else { return false }
    return touch.location(in: window).x <= edge
  }

  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer == pan else { return super.gestureRecognizerShouldBegin(recognizer) }
    let speed = pan.velocity(in: self)
    return speed.x > abs(speed.y)
  }

  // A swipe from the edge comes before a scroll inside the screen, as the system's own does.
  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
  ) -> Bool {
    (other.view as? UIScrollView)?.panGestureRecognizer == other
  }

  // The system's own swipe on the screen goes on with this one, which only watches it then.
  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    (other.view as? UIScrollView)?.panGestureRecognizer != other
  }
}

/// Counts the fingers on the screen while one is on its view, and recognizes nothing. It stays
/// possible, so it takes no touch from another recognizer or from the view, and sees every touch
/// to its end.
private final class Fingers: UIGestureRecognizer {
  private(set) var down = 0

  private func count(_ event: UIEvent) {
    down = event.allTouches?.filter { $0.phase != .ended && $0.phase != .cancelled }.count ?? 0
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { count(event) }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { count(event) }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { count(event) }
  override func reset() { down = 0 }

  override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
}
