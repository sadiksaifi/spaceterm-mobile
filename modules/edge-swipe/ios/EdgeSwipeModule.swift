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

      Prop("anchor") { (view: EdgeSwipeView, anchor: SwipeAnchor?) in
        view.anchor = CGPoint(x: anchor?.x ?? 0, y: anchor?.y ?? 0)
      }

      Prop("scale") { (view: EdgeSwipeView, scale: Double?) in
        view.scale = max(scale ?? 1, 0.01)
      }

      Prop("fill") { (view: EdgeSwipeView, fill: UIColor?) in
        view.fill = fill
      }

      // Takes the screen away as a swipe let go far enough does, from where it is. Says whether
      // it could: a screen it cannot hold stays, for the app to take away another way.
      AsyncFunction("leave") { (view: EdgeSwipeView, promise: Promise) in
        view.leaveNow { promise.resolve($0) }
      }
    }

    View(EdgeSwipeTargetView.self) {
      Prop("name") { (view: EdgeSwipeTargetView, name: String?) in
        view.name = name
      }

      Prop("anchor") { (view: EdgeSwipeTargetView, anchor: SwipeAnchor?) in
        view.anchor = anchor.map { CGPoint(x: $0.x, y: $0.y) }
      }

      Prop("scale") { (view: EdgeSwipeTargetView, scale: Double?) in
        view.scale = scale.map { max($0, 0.01) }
      }

      Prop("bar") { (view: EdgeSwipeTargetView, bar: Double?) in
        view.bar = bar
      }

      Prop("shellInset") { (view: EdgeSwipeTargetView, inset: Double?) in
        view.inset = inset
      }

      Prop("corner") { (view: EdgeSwipeTargetView, corner: Double?) in
        view.corner = corner
      }

      Prop("shell") { (view: EdgeSwipeTargetView, shell: UIColor?) in
        view.shell = shell
      }

      Prop("title") { (view: EdgeSwipeTargetView, title: String?) in
        view.title = title
      }

      Prop("ring") { (view: EdgeSwipeTargetView, ring: UIColor?) in
        view.ring = ring
      }

      Prop("close") { (view: EdgeSwipeTargetView, close: Bool?) in
        view.close = close ?? false
      }
    }
  }
}

/// Where the screen an `EdgeSwipeView` swipes away lands: the view that goes by the swipe's `target`.
class EdgeSwipeTargetView: ExpoView {
  private static let all = NSHashTable<EdgeSwipeTargetView>.weakObjects()
  var name: String?
  /// How the page meets this target, as it shows now, over the swipe's own `anchor` and `scale`.
  var anchor: CGPoint?
  var scale: Double?
  /// The card's shell around what lands on it, with the card's name in its bar: with a `bar`, an
  /// `inset` and a `shell` color, the page lands in a shell of its own that grows around it.
  var bar: Double?
  var inset: Double?
  var corner: Double?
  var shell: UIColor?
  var title: String?
  /// The line the card draws around what lands on it, and whether its bar ends in Close's glyph:
  /// the page's shell draws both on its way, so neither comes late as it lands.
  var ring: UIColor?
  var close = false

  /// The card a page lands on here as: its shell and name, at this view's width.
  var card: Card? {
    guard let bar = bar, let inset = inset, let shell = shell else { return nil }
    return Card(
      shape: SwipeShell(
        bar: CGFloat(bar), inset: CGFloat(inset), corner: CGFloat(corner ?? 0)),
      color: shell, title: title ?? "", width: bounds.width, ring: ring, close: close)
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    Self.all.add(self)
  }

  /// The view named `name` that shows inside `host`.
  static func named(_ name: String, in host: UIView) -> EdgeSwipeTargetView? {
    all.allObjects.first { $0.name == name && $0.window != nil && $0.isDescendant(of: host) }
  }

  /// The view named `name` in `screen`, which may be out of the window, as a screen under is.
  static func named(_ name: String, under screen: UIView) -> EdgeSwipeTargetView? {
    all.allObjects.first { $0.name == name && $0.isDescendant(of: screen) }
  }
}

/// A card as a page lands on it: its shell, the name in its bar, and how wide it is.
struct Card {
  var shape: SwipeShell
  var color: UIColor
  var title: String
  var width: CGFloat
  /// The line around the well, and whether Close's glyph ends the bar.
  var ring: UIColor?
  var close: Bool
  /// The space between the shell's leading edge and the name.
  static let side: CGFloat = 12
}

/// How the page is drawn on its way: see `Flight`.
private enum Look {
  /// How dark the screen under the page is as the swipe holds it, as the system draws it.
  static let dim: CGFloat = 0.26
  /// The page's corners while it is held, about the screen's own, and its target's.
  static let heldCorner: CGFloat = 55
  static let landedCorner: CGFloat = 20
  /// How long the page takes to come under the finger, which has moved by the time it can follow.
  static let grip: CFTimeInterval = 0.1
  /// The system's zoom out, measured on iOS 26: a critically damped spring of about 25 rad/s.
  static let spring = (mass: CGFloat(1), stiffness: CGFloat(625), damping: CGFloat(50))
  /// The landed page fades over its target, and a page with no target on screen fades where it is.
  static let landedFade: TimeInterval = 0.12
  static let fade: TimeInterval = 0.2
  /// How long after a screen zooms in it shows whole, though its stack still moves for longer.
  static let settles: CFTimeInterval = 0.3
}

/// Which touches start a swipe, and when a swipe let go takes the screen away.
private enum Rule {
  /// Points a second. A swipe let go faster than this goes where it is heading: on, or back.
  static let flick: CGFloat = 300
  /// The part of the screen's width past which a swipe let go slower takes the screen away.
  static let far: CGFloat = 0.35

  /// How many times as fast up or down as right a touch may move and still start a swipe. A
  /// thumb swings up as it starts across: of 56 swipes measured on a phone, 14 started faster
  /// up than right, the steepest 1.8 times.
  static let steep: CGFloat = 4

  static func begins(speed: CGPoint) -> Bool {
    speed.x > 0 && abs(speed.y) <= speed.x * steep
  }

  static func leaves(moved: CGFloat, speed: CGFloat, width: CGFloat) -> Bool {
    if speed > flick { return true }
    if speed < -flick { return false }
    return moved > width * far
  }
}

/// The picture of a swiped screen over the screen under it, in a view of the screen's size.
private final class Flight: UIView {
  private var floor: UIImageView?
  private let shade = UIView()
  /// The page's outline, which is its card's shell where it has one, around the `well` the page
  /// shows in. The card's name is in the shell's bar, under the well, which uncovers it.
  private let clip = UIView()
  private let title = UILabel()
  /// Close's glyph at the bar's end, and the line around the well, as the card draws them.
  private let close = UIImageView()
  private let ring = UIView()
  private let well = UIView()
  private let picture = UIImageView()
  private let size: CGSize
  private let card: Card?

  /// `floor` is a picture of the screen under for the page to move over while that screen
  /// cannot be shown itself: where it goes, and the color that shows through it. Until
  /// `dropFloor`, it hides the screen the page is a picture of, and no touch reaches that screen.
  init(
    frame: CGRect, image: UIImage, fill: UIColor?,
    floor: (image: UIImage, place: CGRect, backdrop: UIColor)?, card: Card?
  ) {
    size = frame.size
    self.card = card
    super.init(frame: frame)
    isUserInteractionEnabled = floor != nil
    if let floor = floor {
      let view = UIImageView(image: floor.image)
      view.backgroundColor = floor.backdrop
      view.frame = floor.place
      addSubview(view)
      self.floor = view
    }
    shade.backgroundColor = .black
    shade.alpha = 0
    shade.frame = bounds
    clip.backgroundColor = card?.color ?? fill
    clip.clipsToBounds = true
    clip.layer.cornerCurve = .continuous
    clip.layer.cornerRadius = Look.heldCorner
    clip.frame = bounds
    well.backgroundColor = fill
    well.clipsToBounds = true
    well.layer.cornerCurve = .continuous
    picture.image = image
    // Scaled about its top-left corner, which is what a hold and a landing place.
    picture.layer.anchorPoint = .zero
    picture.bounds = bounds
    if let card = card {
      let size = UIFont.preferredFont(forTextStyle: .subheadline).pointSize
      title.font = .systemFont(ofSize: size, weight: .semibold)
      title.textColor = .label
      title.text = card.title
      title.frame = CGRect(
        x: Card.side, y: 0, width: max(0, card.width - Card.side - card.shape.bar),
        height: card.shape.bar)
      clip.addSubview(title)
      if card.close {
        let glyph = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
        close.image = UIImage(systemName: "xmark", withConfiguration: glyph)
        close.tintColor = .secondaryLabel
        close.contentMode = .center
        close.bounds = CGRect(x: 0, y: 0, width: card.shape.bar, height: card.shape.bar)
        clip.addSubview(close)
      }
    }
    addSubview(shade)
    addSubview(clip)
    clip.addSubview(well)
    well.addSubview(picture)
    if let color = card?.ring {
      ring.isUserInteractionEnabled = false
      ring.layer.borderWidth = 1
      ring.layer.borderColor = color.resolvedColor(with: traitCollection).cgColor
      clip.addSubview(ring)
    }
    shape(formed: 0, in: bounds.size, corner: Look.heldCorner)
  }

  /// The shell `formed` of the way around the page, in an outline `size` large with corners of
  /// `corner`: the well inside it, the name in its bar, and the page pinned to the outline's
  /// top-left corner.
  private func shape(formed: CGFloat, in size: CGSize, corner: CGFloat) {
    let rect = card?.shape.well(in: size, formed: formed) ?? CGRect(origin: .zero, size: size)
    well.frame = rect
    well.layer.cornerRadius = max(0, corner - rect.minX)
    picture.center = CGPoint(x: -rect.minX, y: -rect.minY)
    title.alpha = formed
    ring.frame = rect
    ring.layer.cornerRadius = well.layer.cornerRadius
    ring.alpha = formed
    if let bar = card?.shape.bar {
      close.center = CGPoint(x: size.width - bar / 2, y: bar / 2)
      close.alpha = formed
    }
  }

  required init?(coder: NSCoder) { nil }

  /// The page where a swipe that started at `start` and has moved `moved` holds it, `grip` of the
  /// way from its own place, its picture never drawn smaller than `least`: see `SwipeHold`.
  func hold(start: CGPoint, moved: CGPoint, grip: CGFloat, least: CGFloat) {
    let held = SwipeHold(size: size, start: start, moved: moved, grip: grip, least: least)
    clip.frame = held.clip
    // The shell is whole by the time the swipe is far enough to take the page away.
    let far = size.width * Rule.far
    let formed = grip * (far > 0 ? min(1, max(0, moved.x) / far) : 0)
    shape(formed: formed, in: held.clip.size, corner: Look.heldCorner)
    picture.transform = CGAffineTransform(scaleX: held.drawn, y: held.drawn)
    shade.alpha = Look.dim * grip
  }

  /// How fast the page's middle moves under a finger that moves at `speed` from `start`.
  func speed(start: CGPoint, finger speed: CGPoint) -> CGPoint {
    guard size.width > 0 else { return speed }
    let shrinks = SwipeHold.shrink / size.width
    return CGPoint(
      x: speed.x * (1 + shrinks * (start.x - size.width / 2)),
      y: speed.y + speed.x * shrinks * (start.y - size.height / 2))
  }

  /// Springs the page from where it is held, moving at `speed`, back whole into its place.
  func back(speed: CGPoint, then done: @escaping () -> Void) {
    spring(to: bounds, speed: speed, shape: {
      self.shape(formed: 0, in: self.bounds.size, corner: Look.heldCorner)
      self.picture.transform = .identity
    }, then: done)
  }

  /// Springs the page into `tile` as `fit` has it, in its card's shell where it has one, and
  /// then fades it over the tile. `landed` is called as it is on the tile, before it fades.
  func land(
    on tile: CGRect, fit: SwipeFit, speed: CGPoint, landed onTile: @escaping () -> Void,
    then done: @escaping () -> Void
  ) {
    let landed = fit.landed
    let corner = card.map { $0.shape.corner > 0 ? $0.shape.corner : Look.landedCorner }
      ?? Look.landedCorner
    spring(to: tile, speed: speed, shape: {
      self.clip.layer.cornerRadius = corner
      self.shape(formed: 1, in: tile.size, corner: corner)
      // The page's part that lands on the tile starts at the tile's corner, not the well's.
      let well = self.well.frame.origin
      self.picture.center = CGPoint(x: landed.corner.x - well.x, y: landed.corner.y - well.y)
      self.picture.transform = CGAffineTransform(scaleX: landed.size, y: landed.size)
    }, then: {
      onTile()
      UIView.animate(withDuration: Look.landedFade, animations: { self.clip.alpha = 0 }) { _ in done() }
    })
  }

  /// Fades the page where it is held.
  func fade(then done: @escaping () -> Void) {
    UIView.animate(
      withDuration: Look.fade,
      animations: {
        self.clip.alpha = 0
        self.shade.alpha = 0
      }, completion: { _ in done() })
  }

  /// The screen under shows itself from here.
  func dropFloor() {
    floor?.removeFromSuperview()
    floor = nil
    isUserInteractionEnabled = false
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
 * The swipe is this view's from its start to its end, on the main thread. As it starts, a picture
 * of this screen follows the finger over the screen under it. Let go far or fast enough, the
 * screen leaves its stack and the picture shrinks into the `EdgeSwipeTargetView` named `target`.
 * Let go short, the picture springs back. `onSwipe` says each of these as it happens, so nothing
 * of the swipe waits for JavaScript.
 *
 * What shows under the picture is the stack's own pop, held open, which puts the screen under in
 * the window. A stack cannot start a pop while a transition of its own is still under way, as it
 * is for most of a second after a zoom in, long after the zoom looks over. The picture then moves
 * over a picture of the screen under, and the pop comes once the stack is at rest, with the
 * screen still held or already let go.
 */
class EdgeSwipeView: ExpoView, UIGestureRecognizerDelegate {
  var edge: Double? {
    // A swipe under way ends as the view stops taking one.
    didSet { if edge == nil, pan.state == .began || pan.state == .changed { cancel() } }
  }
  var target: String?
  var anchor = CGPoint.zero
  var scale: Double = 1
  var fill: UIColor?
  let onSwipe = EventDispatcher()
  private let pan = UIPanGestureRecognizer()

  /// A screen a swipe has taken: its stack, the screen it hides, and that screen's picture.
  private final class Hold {
    let stack: RNSScreenStackView
    let navigation: UINavigationController
    let screen: UIView
    let controller: UIViewController
    /// The screen under, and where its top-left corner is in the picture's view.
    let under: UIView
    let place: CGPoint
    let flight: Flight
    let start: CGPoint
    var since: CFTimeInterval?
    /// Whether the stack's pop is held open, and the zoom the system would take the screen away
    /// by, put back should the screen stay.
    var taken = false
    var zoom: UIViewController.Transition?
    /// Once the finger has lifted, whether the screen goes.
    var leaves: Bool?
    /// How the page meets its target, as the target showed when the swipe began: the page lands
    /// so, and is never drawn smaller than that size on the way.
    var fit: SwipeFit?
    var least: CGFloat = 0
    /// What the picture of a screen that goes waits for before it goes too: to be on its
    /// target, and the pop to be over.
    var finishing = false
    var landed = false
    var popped = false
    /// The tile the page lands on, which does not show while the page is out of it.
    weak var tile: UIView?

    func showTile() {
      tile?.alpha = 1
      tile = nil
    }

    init(
      stack: RNSScreenStackView, navigation: UINavigationController, screen: UIView,
      controller: UIViewController, under: UIView, place: CGPoint, flight: Flight, start: CGPoint
    ) {
      self.stack = stack
      self.navigation = navigation
      self.screen = screen
      self.controller = controller
      self.under = under
      self.place = place
      self.flight = flight
      self.start = start
    }
  }
  private var hold: Hold?
  private var ticks: CADisplayLink?
  /// Counts the swipes, so what a swipe left waiting finds out whether it is still the one.
  private var swipe = 0
  /// When the view came into the window, with its screen.
  private var shown: CFTimeInterval = 0
  /// The screen under as it showed when this one came in over it, kept while the stack still
  /// moves this one in. The stack shows the screen under out of place meanwhile, and takes it
  /// out of the window after.
  private var floor: UIImage?
  /// The view's picture, taken as a touch lands at the edge, for the swipe it may become.
  private var ready: (image: UIImage, at: CFTimeInterval)?
  /// How many fingers were down as the last touch landed.
  private var fingers = 1

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    pan.addTarget(self, action: #selector(swiped))
    pan.maximumNumberOfTouches = 1
    pan.delegate = self
    addGestureRecognizer(pan)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard window != nil else { return }
    shown = CACurrentMediaTime()
    pictureUnder()
  }

  /// Pictures the screen under the one this view has just come in with, before the stack moves it.
  private func pictureUnder() {
    floor = nil
    guard let navigation = navigation, navigation.viewControllers.count > 1,
      let screen = navigation.topViewController?.viewIfLoaded, isDescendant(of: screen),
      let under = navigation.viewControllers[navigation.viewControllers.count - 2].viewIfLoaded,
      under.window != nil
    else { return }
    floor = Self.picture(of: under, sharp: false)
    // Kept for one pass of the run loop at least: the stack may not have said yet that it moves.
    DispatchQueue.main.async { [weak self] in
      Self.atRest(navigation) { self?.floor = nil }
    }
  }

  // A view taken out of the window can no longer let go of the screen it holds.
  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    guard newWindow == nil, let held = hold else { return }
    hold = nil
    stopTicks()
    held.leaves = false
    held.showTile()
    held.flight.removeFromSuperview()
    if held.taken { Self.stay(held) }
    onSwipe(["phase": "end", "held": true, "out": false])
  }

  /// Takes the screen away as a swipe let go far enough does, with no finger on it. Says whether
  /// it could hold the screen.
  /// A screen the stack is still bringing in leaves once it is in: one tapped away that soon
  /// has only just come in with no animation, and the stack is at rest within a frame or two.
  func leaveNow(_ took: @escaping (Bool) -> Void) {
    guard let navigation = navigation else { return took(false) }
    Self.atRest(navigation) { [weak self] in took(self?.leaveAtRest() ?? false) }
  }

  private func leaveAtRest() -> Bool {
    guard edge != nil, hold == nil, pan.state == .possible else { return false }
    swipe += 1
    begin(from: CGPoint(x: bounds.midX, y: bounds.midY))
    guard let held = hold else { return false }
    hold = nil
    stopTicks()
    held.leaves = true
    onSwipe(["phase": "end", "held": true, "out": true])
    leave(held, speed: .zero)
    return true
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
      ready = nil
      guard let held = hold else {
        return onSwipe(["phase": "end", "held": false, "out": leaves])
      }
      hold = nil
      stopTicks()
      held.leaves = leaves
      onSwipe(["phase": "end", "held": true, "out": leaves])
      let flying = held.flight.speed(start: held.start, finger: speed)
      if leaves { leave(held, speed: flying) } else { goBack(held, speed: flying) }
    default:
      break
    }
  }

  /// Takes the screen for the swipe that has begun: its picture is under the finger from here.
  /// With `from`, no finger is on it, and it is held where it is.
  private func begin(from still: CGPoint? = nil) {
    guard let navigation = navigation, let stack = stack else { return }
    let screens = navigation.viewControllers
    guard screens.count > 1, let controller = navigation.topViewController,
      let screen = controller.viewIfLoaded, isDescendant(of: screen),
      let host = navigation.viewIfLoaded, let under = screens[screens.count - 2].viewIfLoaded
    else { return }
    // With the stack still moving, the screen under shows as the picture taken of it, once this
    // screen has come in far enough to be pictured whole itself. Only a screen that zooms in has
    // that picture: the stack moves it for a second, over a screen that stays as pictured. Under
    // a screen a split brings in, the canvas has yet to draw the tile the swipe lands on.
    var floor: UIImage?
    if navigation.transitionCoordinator != nil {
      let wait = Look.settles - (CACurrentMediaTime() - shown)
      if wait <= 0, controller.preferredTransition != nil { floor = self.floor }
      guard floor != nil else {
        if still == nil { retry(navigation, in: wait) }
        return
      }
    }
    // The picture a touch at the edge took is for the swipe it became: a screen that leaves with
    // no finger on it is pictured as it shows now.
    let fresh = still == nil ? ready.flatMap { CACurrentMediaTime() - $0.at < 1 ? $0.image : nil } : nil
    ready = nil
    guard let image = fresh ?? Self.picture(of: self) else { return }
    let moved = still == nil ? pan.translation(in: self) : .zero
    let now = still ?? pan.location(in: self)
    let frame = convert(bounds, to: host)
    let place = CGPoint(x: -frame.minX, y: -frame.minY)
    let whole = CGRect(origin: place, size: host.bounds.size)
    let tile = self.target.flatMap { EdgeSwipeTargetView.named($0, under: under) }
    let flight = Flight(
      frame: frame, image: image, fill: fill,
      floor: floor.map { ($0, whole, Self.backdrop(of: host)) }, card: tile?.card)
    host.addSubview(flight)
    let held = Hold(
      stack: stack, navigation: navigation, screen: screen, controller: controller, under: under,
      place: place, flight: flight, start: CGPoint(x: now.x - moved.x, y: now.y - moved.y))
    let own = SwipeFit(anchor: anchor, scale: CGFloat(scale))
    held.fit = tile.map { SwipeFit(anchor: $0.anchor, scale: $0.scale, or: own) }
    // The page is out of its tile from here, until it lands there or goes back.
    held.tile = tile
    tile?.alpha = 0
    held.least = SwipeFit.landing(began: held.fit, now: nil, own: own).least
    hold = held
    Self.take(held)
    let link = CADisplayLink(target: Ticks(self), selector: #selector(Ticks.tick))
    link.add(to: .main, forMode: .common)
    ticks = link
    onSwipe(["phase": "start"])
  }

  /// Begins again once the screen can be taken: in `wait` seconds, or with the stack at rest.
  private func retry(_ navigation: UINavigationController, in wait: CFTimeInterval) {
    let waiting = swipe
    let again = { [weak self] in
      guard let self = self, self.swipe == waiting, self.hold == nil,
        self.pan.state == .began || self.pan.state == .changed
      else { return }
      self.begin()
    }
    if wait > 0 {
      DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: again)
    } else {
      Self.atRest(navigation, again)
    }
  }

  /// Holds the stack's pop open for the screen `held` has, now or once the stack is at rest.
  private static func take(_ held: Hold) {
    atRest(held.navigation) {
      // Let go short meanwhile, the screen stays, and there is nothing to hold.
      guard !held.taken, held.leaves != false else { return }
      guard held.navigation.topViewController === held.controller, held.screen.window != nil else {
        // The screen left another way meanwhile.
        held.popped = true
        return settle(held)
      }
      // UIKit asks the stack for no animator of its own when it zooms, and a zoom cannot be held.
      held.zoom = held.controller.preferredTransition
      held.controller.preferredTransition = nil
      held.stack.startScreenTransition()
      held.screen.alpha = 0
      held.taken = true
      whenStarted(held) {
        held.flight.dropFloor()
        if held.leaves == true { finish(held) }
      }
    }
  }

  /// Puts the picture where the finger holds it. It comes under the finger over a few frames,
  /// counted from the first frame after the hold, which is the one that drew the screen under it.
  fileprivate func follow(at time: CFTimeInterval? = nil) {
    guard let held = hold else { return }
    if held.since == nil, let time = time { held.since = time }
    let passed = held.since.map { (time ?? CACurrentMediaTime()) - $0 } ?? 0
    let part = CGFloat(min(1, max(0, passed / Look.grip)))
    // Eases out: fast at first, as the finger is already ahead.
    let grip = 1 - (1 - part) * (1 - part) * (1 - part)
    held.flight.hold(
      start: held.start, moved: pan.translation(in: self), grip: grip, least: held.least)
    if part >= 1 { stopTicks() }
  }

  private func stopTicks() {
    ticks?.invalidate()
    ticks = nil
  }

  /// The swipe was let go far enough: the screen goes, and its picture lands on the target.
  private func leave(_ held: Hold, speed: CGPoint) {
    let flight = held.flight
    let (target, own) = (self.target, SwipeFit(anchor: anchor, scale: CGFloat(scale)))
    let land = {
      let tile = target.flatMap { EdgeSwipeTargetView.named($0, in: held.navigation.view) }
      let rect = tile.flatMap { Self.place(of: $0, in: held.under) }?
        .offsetBy(dx: held.place.x, dy: held.place.y)
      let done = {
        held.showTile()
        held.landed = true
        Self.settle(held)
      }
      if let rect = rect, rect.width > 0, rect.height > 0, rect.intersects(flight.bounds) {
        // See `SwipeFit.landing`.
        let now = tile.map { (anchor: $0.anchor, scale: $0.scale) }
        flight.land(
          on: rect, fit: SwipeFit.landing(began: held.fit, now: now, own: own), speed: speed,
          landed: { held.showTile() }, then: done)
      } else {
        flight.fade(then: done)
      }
    }
    // A screen not yet taken has its picture over one of the screen under, whose target is in
    // the window still. Its pop comes with the stack at rest: see `take`.
    guard held.taken else { return land() }
    // A flick is let go before UIKit has put the screen under in the window, and its picture
    // stays where it is held until the target is there to land on.
    Self.whenStarted(held) {
      land()
      Self.finish(held)
    }
  }

  /// Ends the pop `held` holds open: the screen is gone.
  private static func finish(_ held: Hold) {
    guard !held.finishing else { return }
    held.finishing = true
    held.stack.finishScreenTransition(false)
    // The screen is gone with the pop. Shown again before that, it would be over the picture.
    afterTransition(held.navigation) {
      held.screen.alpha = 1
      held.popped = true
      settle(held)
    }
  }

  /// Takes away the picture of a screen that has gone, once it has landed and the screen under
  /// shows in its place.
  private static func settle(_ held: Hold) {
    if held.landed, held.popped { held.flight.removeFromSuperview() }
  }

  /// The swipe was let go short: the picture goes back, and then the screen stays.
  private func goBack(_ held: Hold, speed: CGPoint) {
    held.flight.back(speed: speed) {
      held.showTile()
      held.flight.removeFromSuperview()
      if held.taken { Self.stay(held) }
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
    if held.under.window != nil || tries >= 20 { return block() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.0 / 60) {
      whenStarted(held, tries: tries + 1, block)
    }
  }

  /// Where `view` is laid out in `host`, a view over it. The stack moves the screen under by
  /// its layers while a transition is under way, which the views' own conversion would count in.
  private static func place(of view: UIView, in host: UIView) -> CGRect? {
    var rect = view.bounds
    var each = view
    while each !== host {
      guard let above = each.superview else { return nil }
      rect.origin.x += each.frame.minX - each.bounds.minX
      rect.origin.y += each.frame.minY - each.bounds.minY
      each = above
    }
    return rect
  }

  /// The color that shows through `view`, whose screens draw no background of their own.
  private static func backdrop(of view: UIView) -> UIColor {
    var each: UIView? = view
    while let now = each {
      if let color = now.layer.backgroundColor, color.alpha >= 1 { return UIColor(cgColor: color) }
      each = now.superview
    }
    return .systemBackground
  }

  private static func afterTransition(
    _ navigation: UINavigationController, _ block: @escaping () -> Void
  ) {
    guard let coordinator = navigation.transitionCoordinator else { return block() }
    coordinator.animate(alongsideTransition: nil) { _ in block() }
  }

  /// Runs `block` with no transition of the stack's under way: now, or once those that are have
  /// ended. The stack counts a transition as under way until the pass of the run loop that ends
  /// it is over.
  private static func atRest(_ navigation: UINavigationController, _ block: @escaping () -> Void) {
    guard let coordinator = navigation.transitionCoordinator else { return block() }
    coordinator.animate(alongsideTransition: nil) { _ in
      DispatchQueue.main.async { atRest(navigation, block) }
    }
  }

  /// Ends the swipe under way as one the system took away.
  private func cancel() {
    pan.isEnabled = false
    pan.isEnabled = true
  }

  /// A view's pixels as they show now. The render server's own copy (`snapshotView`) shares the
  /// surfaces SwiftUI draws into, so text drawn after shows in it, misplaced. A picture not
  /// `sharp` has fewer pixels than the screen and takes less time, for what shows dimmed and
  /// briefly.
  private static func picture(of view: UIView, sharp: Bool = true) -> UIImage? {
    let bounds = view.bounds
    guard bounds.width > 0, bounds.height > 0 else { return nil }
    var whole = false
    let format = UIGraphicsImageRendererFormat.preferred()
    if !sharp { format.scale = min(format.scale, 2) }
    let image = UIGraphicsImageRenderer(bounds: bounds, format: format).image { _ in
      whole = view.drawHierarchy(in: bounds, afterScreenUpdates: false)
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

  // UIKit asks this once for the event that brings a touch, before it asks about the touch.
  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive event: UIEvent) -> Bool {
    let down = event.allTouches?.filter { $0.phase != .ended && $0.phase != .cancelled }
    fingers = down?.count ?? 1
    return true
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    // Two fingers pinch or drag, which is the terminal's, wherever they land: the touch at the
    // edge starts no swipe then. A swipe that has begun goes on under the finger it began with.
    guard fingers <= 1 else {
      if pan.state == .possible { cancel() }
      return false
    }
    guard let edge = edge, touch.location(in: window).x <= edge else { return false }
    // The picture a swipe needs takes a few frames to draw, which a touch that has just landed
    // has to spare and a swipe that has begun does not.
    DispatchQueue.main.async { [weak self] in
      guard let self = self, self.hold == nil, let image = Self.picture(of: self) else { return }
      self.ready = (image, CACurrentMediaTime())
    }
    return true
  }

  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer == pan else { return super.gestureRecognizerShouldBegin(recognizer) }
    return Rule.begins(speed: pan.velocity(in: self))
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

/// Where the part of a page that lands on the target starts, in points.
struct SwipeAnchor: Record {
  @Field var x: Double = 0
  @Field var y: Double = 0
}
