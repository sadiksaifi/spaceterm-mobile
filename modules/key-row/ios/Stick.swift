import Libspaceterm
import UIKit

/**
 * The stick, which stands in for the four arrow keys: a ball on the glass under it. Neither system
 * has one, so it is ours.
 *
 * Touched, a lens of clear glass lifts out of the capsule under it, as the pill bar's does: it
 * swells past the capsule and shows what it is over larger. The ball, in the color of the
 * symbol beside it, then follows the finger anywhere inside the lens, stretching with its speed,
 * and the lens leans after it.
 * Pushed far enough up, down, left, or right, it sends that arrow, and held there it repeats it,
 * faster the further it is pushed. Let go, the ball springs back to the middle as the lens settles.
 */
final class Stick: UIView {
  /** Each arrow the stick sends, the first and each repeat. */
  var onPush: (Key) -> Void = { _ in }
  /** The finger lifted, after the stick sent an arrow or not. */
  var onLetGo: (_ pushed: Bool) -> Void = { _ in }
  /** An arrow sent once, by VoiceOver, apart from any push of the stick. */
  var onArrow: (Key) -> Void = { _ in }
  /** Where a touch lands on the stick, in its own points; all of it if not given. */
  var touchArea: CGRect?
  /** The capsule the stick is on, which its lens stands over, and the symbols on it. */
  var capsule: UIView? {
    get { lift.capsule }
    set { lift.capsule = newValue }
  }
  var symbols: [(image: UIImage, view: UIView)] {
    get { lift.symbols }
    set { lift.symbols = newValue }
  }

  /** How much the lens swells while touched. */
  private static let swell: CGFloat = 1.36
  /** The ball's size at rest, and how much it grows while touched. */
  static let ball: CGFloat = 18
  private static let ballLift: CGFloat = 1.3
  /** The ball stays this far inside the lens's edge; past there, it resists the finger. */
  private static let rim: CGFloat = 4
  /** How much of the finger's way past the rim the ball still follows. */
  private static let give: CGFloat = 0.18
  /** The ball this far from the middle pushes the stick; back within `rest`, it lets go. */
  private static let push: CGFloat = 9
  private static let rest: CGFloat = 6
  /** A held push repeats after `delay`, then from every `slowest` near the push to every
   * `fastest` at the rim, as a held key repeats. */
  private static let delay: TimeInterval = 0.38
  private static let slowest: TimeInterval = 1.0 / 10
  private static let fastest: TimeInterval = 1.0 / 26
  /** How far the lens leans after the ball, and how much it stretches toward it, at the rim. */
  private static let lean: CGFloat = 3
  private static let pull: CGFloat = 0.07
  /** The ball's stretch at speed, and the speed in points a second that stretches it fully. */
  private static let stretch: CGFloat = 0.35
  private static let fullSpeed: CGFloat = 1600

  private lazy var lift = Lift(in: self)
  private let ballView = UIView()
  private let press = UILongPressGestureRecognizer()
  private let lifted = UIImpactFeedbackGenerator(style: .soft)
  private let feedback = UISelectionFeedbackGenerator()

  private var touched = false
  private var landed = CGPoint.zero
  /** The ball's place from the middle, and its speed, both in points. */
  private var offset = CGPoint.zero
  private var velocity = CGPoint.zero
  private var lastSample: (point: CGPoint, time: CFTimeInterval)?
  private var direction: Key?
  private var pushed = false
  private var repeater: Timer?
  private var ticker: CADisplayLink?

  override init(frame: CGRect) {
    super.init(frame: frame)
    ballView.isUserInteractionEnabled = false
    ballView.cornerConfiguration = .capsule()
    // The ball over the lens.
    _ = lift
    addSubview(ballView)
    ballView.backgroundColor = .label

    // No wait and no limit: the stick follows the finger from the moment it lands.
    press.minimumPressDuration = 0
    press.allowableMovement = .greatestFiniteMagnitude
    press.addTarget(self, action: #selector(pressed))
    addGestureRecognizer(press)

    isAccessibilityElement = true
    accessibilityLabel = "Arrow keys"
    accessibilityCustomActions = [
      ("Up", Key.up), ("Down", Key.down), ("Left", Key.left), ("Right", Key.right),
    ].map { name, key in
      UIAccessibilityCustomAction(name: name) { [weak self] _ in
        self?.onArrow(key)
        return true
      }
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  /** The farthest the ball goes from the middle without resisting. */
  private var reach: CGFloat {
    bounds.width / 2 * Self.swell - Self.ball * Self.ballLift / 2 - Self.rim
  }

  // MARK: The finger

  @objc private func pressed() {
    let at = press.location(in: self)
    switch press.state {
    case .began:
      landed = at
      pushed = false
      touch(true)
    case .changed:
      follow(CGPoint(x: at.x - landed.x, y: at.y - landed.y))
    default:
      touch(false)
      aim(nil)
      onLetGo(pushed)
    }
  }

  private func touch(_ down: Bool) {
    touched = down
    if down {
      lifted.impactOccurred(intensity: 0.6)
      feedback.prepare()
      offset = .zero
      velocity = .zero
      lastSample = nil
      let ticker = CADisplayLink(target: self, selector: #selector(tick))
      ticker.add(to: .main, forMode: .common)
      self.ticker = ticker
    } else {
      ticker?.invalidate()
      ticker = nil
      offset = .zero
      velocity = .zero
    }
    lift.lift(down) { self.place() }
  }

  /** The finger is `finger` from where it landed. */
  private func follow(_ finger: CGPoint) {
    let distance = hypot(finger.x, finger.y)
    let reach = reach
    // Up to the rim the ball sits under the finger; past it, it gives a little, and stops at the
    // lens's edge.
    let travel = distance <= reach ? distance : min(reach + (distance - reach) * Self.give, reach + Self.rim)
    let scale = distance > 0 ? travel / distance : 0
    offset = CGPoint(x: finger.x * scale, y: finger.y * scale)
    aim(direction(of: offset))
    place()
  }

  /** The speed, sampled each frame, so the ball's stretch fades when the finger stops. */
  @objc private func tick(_ link: CADisplayLink) {
    let now = link.timestamp
    if let last = lastSample, now > last.time {
      let dt = CGFloat(now - last.time)
      let raw = CGPoint(x: (offset.x - last.point.x) / dt, y: (offset.y - last.point.y) / dt)
      // Smoothed, so one uneven frame does not jolt the ball.
      velocity = CGPoint(x: velocity.x * 0.6 + raw.x * 0.4, y: velocity.y * 0.6 + raw.y * 0.4)
    }
    lastSample = (offset, now)
    UIView.performWithoutAnimation { place() }
  }

  private func direction(of offset: CGPoint) -> Key? {
    let distance = hypot(offset.x, offset.y)
    if distance < Self.rest || (direction == nil && distance < Self.push) { return nil }
    if abs(offset.x) > abs(offset.y) { return offset.x > 0 ? .right : .left }
    return offset.y > 0 ? .down : .up
  }

  // MARK: Arrows

  private func aim(_ next: Key?) {
    guard next != direction else { return }
    direction = next
    repeater?.invalidate()
    repeater = nil
    guard let next else { return }
    feedback.selectionChanged()
    pushed = true
    onPush(next)
    schedule(next, after: Self.delay)
  }

  /** The next repeat, which comes sooner the further the ball is pushed. */
  private func schedule(_ key: Key, after interval: TimeInterval) {
    let repeater = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
      guard let self, self.direction == key else { return }
      self.onPush(key)
      self.schedule(key, after: self.repeatInterval)
    }
    RunLoop.main.add(repeater, forMode: .common)
    self.repeater = repeater
  }

  private var repeatInterval: TimeInterval {
    let depth = (hypot(offset.x, offset.y) - Self.push) / max(reach - Self.push, 1)
    let t = min(max(depth, 0), 1)
    return Self.slowest + (Self.fastest - Self.slowest) * TimeInterval(t)
  }

  // MARK: Drawing

  /** The lens and the ball where the touch and the finger put them. */
  private func place() {
    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    lift.outline.bounds = CGRect(origin: .zero, size: bounds.size)
    lift.outline.center = center
    ballView.bounds = CGRect(x: 0, y: 0, width: Self.ball, height: Self.ball)

    guard touched else {
      lift.outline.transform = .identity
      ballView.center = center
      ballView.transform = .identity
      return
    }

    // The lens leans after the ball and stretches toward it, as if the ball pulled it: longer
    // the way it is pulled and narrower across. The lens is a capsule, so it stretches only up and
    // down or left and right; pulled aslant, it stretches both ways by their shares.
    let distance = hypot(offset.x, offset.y)
    let depth = min(distance / max(reach, 1), 1)
    let unit = distance > 0 ? CGPoint(x: offset.x / distance, y: offset.y / distance) : .zero
    let wide = unit.x * unit.x
    let tall = unit.y * unit.y
    lift.outline.transform = CGAffineTransform(translationX: unit.x * Self.lean * depth, y: unit.y * Self.lean * depth)
      .scaledBy(
        x: Self.swell * (1 + Self.pull * depth * (wide - tall / 2)),
        y: Self.swell * (1 + Self.pull * depth * (tall - wide / 2)))

    // The ball stretches along its way as it moves, and rounds up again as it slows.
    let speed = hypot(velocity.x, velocity.y)
    let s = 1 + Self.stretch * min(speed / Self.fullSpeed, 1)
    let heading = speed > 1 ? atan2(velocity.y, velocity.x) : 0
    ballView.center = CGPoint(x: center.x + offset.x, y: center.y + offset.y)
    ballView.transform = CGAffineTransform(rotationAngle: heading)
      .scaledBy(x: Self.ballLift * s, y: Self.ballLift / s)
      .rotated(by: -heading)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    touchArea?.contains(point) ?? super.point(inside: point, with: event)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    UIView.performWithoutAnimation {
      // Room for the lens at its largest and farthest, and for its rim past that.
      let size = bounds.width
      lift.reserve(size * (Self.swell * (1 + Self.pull) - 1) / 2 + Self.lean, in: self)
      place()
    }
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil {
      lift.land()
      repeater?.invalidate()
      repeater = nil
      ticker?.invalidate()
      ticker = nil
    }
  }
}
