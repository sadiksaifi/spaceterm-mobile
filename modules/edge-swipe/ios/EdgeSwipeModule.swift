import ExpoModulesCore
import RNScreens
import UIKit

public class EdgeSwipeModule: Module {
  public func definition() -> ModuleDefinition {
    // Expo module names share one namespace, so the name carries the app's.
    Name("SpaceTermEdgeSwipe")

    View(EdgeSwipeView.self) {
      Events("onSwipe")

      Prop("edge") { (view: EdgeSwipeView, edge: Double?) in
        view.edge = edge
      }

      Prop("target") { (view: EdgeSwipeView, target: String?) in
        view.target = target
      }

      Prop("anchor") { (view: EdgeSwipeView, anchor: Double?) in
        view.anchor = anchor ?? 0
      }

      Prop("scale") { (view: EdgeSwipeView, scale: Double?) in
        view.scale = max(scale ?? 1, 0.01)
      }

      Prop("fill") { (view: EdgeSwipeView, fill: UIColor?) in
        view.fill = fill
      }
    }

    View(EdgeSwipeTargetView.self) {
      Prop("name") { (view: EdgeSwipeTargetView, name: String?) in
        view.name = name
      }
    }
  }
}

/// Where the screen an `EdgeSwipeView` swipes away lands: the view that goes by the swipe's `target`.
class EdgeSwipeTargetView: ExpoView {
  private static let all = NSHashTable<EdgeSwipeTargetView>.weakObjects()
  var name: String?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    Self.all.add(self)
  }

  /// The view named `name` that shows inside `host`.
  static func named(_ name: String, in host: UIView) -> EdgeSwipeTargetView? {
    all.allObjects.first { $0.name == name && $0.window != nil && $0.isDescendant(of: host) }
  }
}

/// How the page is drawn on its way: see `Flight`.
private enum Look {
  /// How much smaller the page is once a swipe has crossed the screen, as the system's zoom has it.
  static let shrink: CGFloat = 0.65
  /// How dark the screen under the page is as the swipe holds it, as the system draws it.
  static let dim: CGFloat = 0.26
  /// The page's corners while it is held, about the screen's own, and its target's.
  static let heldCorner: CGFloat = 55
  static let landedCorner: CGFloat = 16
  /// How long the page takes to come under the finger, which has moved by the time it can follow.
  static let grip: CFTimeInterval = 0.1
  /// The system's zoom out, measured on iOS 26: a critically damped spring of about 25 rad/s.
  static let spring = (mass: CGFloat(1), stiffness: CGFloat(625), damping: CGFloat(50))
  /// The landed page fades over its target, and a page with no target on screen fades where it is.
  static let landedFade: TimeInterval = 0.12
  static let fade: TimeInterval = 0.2
}

/// When a swipe let go takes the screen away.
private enum Rule {
  /// Points a second. A swipe let go faster than this goes where it is heading: on, or back.
  static let flick: CGFloat = 300
  /// The part of the screen's width past which a swipe let go slower takes the screen away.
  static let far: CGFloat = 0.35

  static func leaves(moved: CGFloat, speed: CGFloat, width: CGFloat) -> Bool {
    if speed > flick { return true }
    if speed < -flick { return false }
    return moved > width * far
  }
}

/// The picture of a swiped screen over the screen under it, in a view of the screen's size.
private final class Flight: UIView {
  private let shade = UIView()
  private let clip = UIView()
  private let picture = UIImageView()
  private let size: CGSize

  init(frame: CGRect, image: UIImage, fill: UIColor?) {
    size = frame.size
    super.init(frame: frame)
    isUserInteractionEnabled = false
    shade.backgroundColor = .black
    shade.alpha = 0
    shade.frame = bounds
    clip.backgroundColor = fill
    clip.clipsToBounds = true
    clip.layer.cornerCurve = .continuous
    clip.layer.cornerRadius = Look.heldCorner
    clip.frame = bounds
    picture.image = image
    // Scaled about its top-left corner, which is what a hold and a landing place.
    picture.layer.anchorPoint = .zero
    picture.bounds = bounds
    picture.center = .zero
    addSubview(shade)
    addSubview(clip)
    clip.addSubview(picture)
  }

  required init?(coder: NSCoder) { nil }

  /// The page where a swipe that landed at `start` and has moved `moved` holds it, `grip` of the
  /// way from its own place: smaller the further right, with the point touched under the finger.
  func hold(start: CGPoint, moved: CGPoint, grip: CGFloat) {
    let dx = max(0, moved.x)
    let scale = 1 - Look.shrink * min(1, size.width > 0 ? dx / size.width : 0)
    let held = 1 + (scale - 1) * grip
    let x = (start.x + dx - start.x * scale) * grip
    let y = (start.y + moved.y - start.y * scale) * grip
    clip.frame = CGRect(x: x, y: y, width: size.width * held, height: size.height * held)
    picture.transform = CGAffineTransform(scaleX: held, y: held)
    shade.alpha = Look.dim * grip
  }

  /// How fast the page's middle moves under a finger that moves at `speed` from `start`.
  func speed(start: CGPoint, finger speed: CGPoint) -> CGPoint {
    guard size.width > 0 else { return speed }
    let shrinks = Look.shrink / size.width
    return CGPoint(
      x: speed.x * (1 + shrinks * (start.x - size.width / 2)),
      y: speed.y + speed.x * shrinks * (start.y - size.height / 2))
  }

  /// Springs the page from where it is held, moving at `speed`, back whole into its place.
  func back(speed: CGPoint, then done: @escaping () -> Void) {
    spring(to: bounds, speed: speed, shape: {
      self.picture.transform = .identity
    }, then: done)
  }

  /// Springs the page into `tile`: the part of it from `anchor` down, at one `scale`th of its
  /// size, lands on the tile, and then fades over it.
  func land(
    on tile: CGRect, anchor: CGFloat, scale: CGFloat, speed: CGPoint, then done: @escaping () -> Void
  ) {
    spring(to: tile, speed: speed, shape: {
      self.clip.layer.cornerRadius = Look.landedCorner
      self.picture.center = CGPoint(x: 0, y: -anchor / scale)
      self.picture.transform = CGAffineTransform(scaleX: 1 / scale, y: 1 / scale)
    }, then: {
      UIView.animate(withDuration: Look.landedFade, animations: { self.clip.alpha = 0 }) { _ in done() }
    })
  }

  /// Fades the page where it is held.
  func fade(then done: @escaping () -> Void) {
    UIView.animate(withDuration: Look.fade, animations: { self.alpha = 0 }) { _ in done() }
  }

  /// The page's middle keeps the finger's speed as it is let go. Its size starts from rest.
  private func spring(
    to rect: CGRect, speed: CGPoint, shape: @escaping () -> Void, then done: @escaping () -> Void
  ) {
    let from = clip.center
    let to = CGPoint(x: rect.midX, y: rect.midY)
    let part = { (speed: CGFloat, way: CGFloat) -> CGFloat in
      abs(way) < 1 ? 0 : max(-40, min(40, speed / way))
    }
    let moving = CGVector(dx: part(speed.x, to.x - from.x), dy: part(speed.y, to.y - from.y))
    let timing = { (speed: CGVector) in
      UISpringTimingParameters(
        mass: Look.spring.mass, stiffness: Look.spring.stiffness, damping: Look.spring.damping,
        initialVelocity: speed)
    }
    var left = 2
    let landed: (UIViewAnimatingPosition) -> Void = { _ in
      left -= 1
      if left == 0 { done() }
    }
    let place = UIViewPropertyAnimator(duration: 0, timingParameters: timing(moving))
    place.addAnimations { self.clip.center = to }
    place.addCompletion(landed)
    let size = UIViewPropertyAnimator(duration: 0, timingParameters: timing(.zero))
    size.addAnimations {
      self.clip.bounds.size = rect.size
      self.shade.alpha = 0
      shape()
    }
    size.addCompletion(landed)
    place.startAnimation()
    size.startAnimation()
  }
}

/**
 * Its children, and the swipe right that starts within `edge` points of the screen's left edge,
 * which takes the screen this view is in back to the one under it.
 *
 * The swipe is this view's from its start to its end, on the main thread. As it starts, the view
 * starts the pop of its screen and holds it open: the screen under it is put in the window, and a
 * picture of this screen follows the finger over it. Let go far or fast enough, the pop ends and
 * the picture shrinks into the `EdgeSwipeTargetView` named `target`. Let go short, the picture
 * springs back and the pop is taken back. `onSwipe` says each of these as it happens, so nothing
 * of the swipe waits for JavaScript.
 *
 * A screen with a transition of its stack still under way cannot be held. Its swipe moves
 * nothing, and `onSwipe` says at its end whether it was let go far enough.
 */
class EdgeSwipeView: ExpoView, UIGestureRecognizerDelegate {
  var edge: Double? {
    // A swipe under way ends as the view stops taking one.
    didSet { if edge == nil, pan.state == .began || pan.state == .changed { cancel() } }
  }
  var target: String?
  var anchor: Double = 0
  var scale: Double = 1
  var fill: UIColor?
  let onSwipe = EventDispatcher()
  private let pan = UIPanGestureRecognizer()

  /// A pop this view holds open: its stack, the screen it hides, and that screen's picture.
  private struct Hold {
    let stack: RNSScreenStackView
    let navigation: UINavigationController
    let screen: UIView
    let controller: UIViewController
    /// The zoom the system would take the screen away by, put back should the screen stay.
    let zoom: UIViewController.Transition?
    let flight: Flight
    let start: CGPoint
    var since: CFTimeInterval?
  }
  private var hold: Hold?
  private var ticks: CADisplayLink?
  /// Counts the swipes, so what a swipe left waiting finds out whether it is still the one.
  private var swipe = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    pan.addTarget(self, action: #selector(swiped))
    pan.maximumNumberOfTouches = 1
    pan.delegate = self
    addGestureRecognizer(pan)
  }

  // A view taken out of the window can no longer let go of the pop it holds.
  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    guard newWindow == nil, let held = hold else { return }
    hold = nil
    stopTicks()
    held.flight.removeFromSuperview()
    Self.stay(held)
    onSwipe(["phase": "end", "held": true, "out": false])
  }

  @objc private func swiped() {
    switch pan.state {
    case .began:
      swipe += 1
      cancelTouches()
      begin()
    case .changed:
      follow()
    case .ended, .cancelled, .failed:
      let speed = pan.velocity(in: self)
      let moved = pan.translation(in: self)
      let leaves = pan.state == .ended
        && Rule.leaves(moved: moved.x, speed: speed.x, width: bounds.width)
      guard let held = hold else {
        return onSwipe(["phase": "end", "held": false, "out": leaves])
      }
      hold = nil
      stopTicks()
      onSwipe(["phase": "end", "held": true, "out": leaves])
      let flying = held.flight.speed(start: held.start, finger: speed)
      if leaves { leave(held, speed: flying) } else { goBack(held, speed: flying) }
    default:
      break
    }
  }

  /// Holds the screen for the swipe that has begun, now or once its stack is at rest.
  private func begin() {
    guard let navigation = navigation else { return }
    if let coordinator = navigation.transitionCoordinator {
      let waiting = swipe
      coordinator.animate(alongsideTransition: nil) { [weak self] _ in
        // The stack counts the transition as under way until this pass of the run loop is over.
        DispatchQueue.main.async {
          guard let self = self, self.swipe == waiting, self.hold == nil,
            self.pan.state == .began || self.pan.state == .changed
          else { return }
          self.begin()
        }
      }
      return
    }
    guard let stack = stack, navigation.viewControllers.count > 1,
      let controller = navigation.topViewController, let screen = controller.viewIfLoaded,
      isDescendant(of: screen), let host = navigation.viewIfLoaded, let image = picture()
    else { return }
    let moved = pan.translation(in: self)
    let now = pan.location(in: self)
    let flight = Flight(frame: convert(bounds, to: host), image: image, fill: fill)
    host.addSubview(flight)
    // UIKit asks the stack for no animator of its own when it zooms, and a zoom cannot be held.
    let zoom = controller.preferredTransition
    controller.preferredTransition = nil
    stack.startScreenTransition()
    screen.alpha = 0
    hold = Hold(
      stack: stack, navigation: navigation, screen: screen, controller: controller, zoom: zoom,
      flight: flight, start: CGPoint(x: now.x - moved.x, y: now.y - moved.y), since: nil)
    let link = CADisplayLink(target: Ticks(self), selector: #selector(Ticks.tick))
    link.add(to: .main, forMode: .common)
    ticks = link
    onSwipe(["phase": "start"])
  }

  /// Puts the picture where the finger holds it. It comes under the finger over a few frames,
  /// counted from the first frame after the hold, which is the one that drew the screen under it.
  fileprivate func follow(at time: CFTimeInterval? = nil) {
    guard var held = hold else { return }
    if held.since == nil, let time = time {
      held.since = time
      hold = held
    }
    let passed = held.since.map { (time ?? CACurrentMediaTime()) - $0 } ?? 0
    let part = CGFloat(min(1, max(0, passed / Look.grip)))
    // Eases out: fast at first, as the finger is already ahead.
    let grip = 1 - (1 - part) * (1 - part) * (1 - part)
    held.flight.hold(start: held.start, moved: pan.translation(in: self), grip: grip)
    if part >= 1 { stopTicks() }
  }

  private func stopTicks() {
    ticks?.invalidate()
    ticks = nil
  }

  /// The swipe was let go far enough: the screen goes, and its picture lands on the target. A
  /// flick is let go before UIKit has put the screen under this one in the window, and its
  /// picture stays where it is held until the target is there to land on.
  private func leave(_ held: Hold, speed: CGPoint) {
    let flight = held.flight
    let (target, anchor, scale) = (self.target, CGFloat(self.anchor), CGFloat(self.scale))
    Self.whenStarted(held) {
      let tile = target.flatMap { EdgeSwipeTargetView.named($0, in: held.navigation.view) }
      let rect = tile.map { $0.convert($0.bounds, to: flight) }
      held.stack.finishScreenTransition(false)
      // The screen is gone with the pop. Shown again before that, it would be over the picture.
      Self.afterTransition(held.navigation) { held.screen.alpha = 1 }
      let done = { flight.removeFromSuperview() }
      if let rect = rect, rect.width > 0, rect.height > 0, rect.intersects(flight.bounds) {
        flight.land(on: rect, anchor: anchor, scale: scale, speed: speed, then: done)
      } else {
        flight.fade(then: done)
      }
    }
  }

  /// The swipe was let go short: the picture goes back, and then the screen stays.
  private func goBack(_ held: Hold, speed: CGPoint) {
    held.flight.back(speed: speed) {
      held.flight.removeFromSuperview()
      Self.stay(held)
    }
  }

  /// Shows the screen again and takes its pop back.
  private static func stay(_ held: Hold) {
    held.screen.alpha = 1
    whenStarted(held) {
      held.stack.finishScreenTransition(true)
      afterTransition(held.navigation) {
        if held.controller.preferredTransition == nil {
          held.controller.preferredTransition = held.zoom
        }
      }
    }
  }

  /// Runs `block` once UIKit has started the pop `held` asked for: the screen under is in the
  /// window. In every run measured UIKit had started it by the time the ask returned. A pop told
  /// to end before it starts would stay open for good, so one UIKit put off is waited for.
  private static func whenStarted(_ held: Hold, tries: Int = 0, _ block: @escaping () -> Void) {
    let under = held.navigation.viewControllers.last?.viewIfLoaded
    if under?.window != nil || tries >= 20 { return block() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 60) {
      whenStarted(held, tries: tries + 1, block)
    }
  }

  private static func afterTransition(
    _ navigation: UINavigationController, _ block: @escaping () -> Void
  ) {
    guard let coordinator = navigation.transitionCoordinator else { return block() }
    coordinator.animate(alongsideTransition: nil) { _ in block() }
  }

  /// Ends the swipe under way as one the system took away.
  private func cancel() {
    pan.isEnabled = false
    pan.isEnabled = true
  }

  /// The view's pixels as they show now. The render server's own copy (`snapshotView`) shares the
  /// surfaces SwiftUI draws into, so text drawn after shows in it, misplaced.
  private func picture() -> UIImage? {
    guard bounds.width > 0, bounds.height > 0 else { return nil }
    var whole = false
    let format = UIGraphicsImageRendererFormat.preferred()
    let image = UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
      whole = drawHierarchy(in: bounds, afterScreenUpdates: false)
    }
    return whole ? image : nil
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

  // It takes the touch from nothing else: the system's own gestures on a screen that takes
  // this swipe are off, and React Native's touches are ended as the swipe begins.
  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    (other.view as? UIScrollView)?.panGestureRecognizer != other
  }
}

/// Calls its view each frame without keeping it: a display link keeps its target.
private final class Ticks: NSObject {
  private weak var view: EdgeSwipeView?

  init(_ view: EdgeSwipeView) {
    self.view = view
  }

  @objc func tick(_ link: CADisplayLink) {
    view?.follow(at: link.targetTimestamp)
  }
}
