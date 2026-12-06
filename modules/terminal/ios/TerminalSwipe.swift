import Libspaceterm
import UIKit

/**
 * Turns vertical swipes on a terminal into whole rows for the program that asked for the wheel,
 * as a scroll view would move its content: a finger moving down asks for older rows. After the
 * finger lifts, the rows keep coming as the swipe slows, at the system's scroll deceleration,
 * until a touch stops them. A horizontal swipe is left to the gestures around the terminal, such
 * as the one that zooms out. It also tells of each finger that comes down on the terminal.
 */
final class TerminalSwipe: NSObject, UIGestureRecognizerDelegate {
  /** Told of each swipe's rows, positive toward older ones, and where the finger is. */
  var onRows: ((Int32, SwipePhase, CGPoint) -> Void)?
  /** Told of each finger that comes down. */
  var onTouch: (() -> Void)?
  /** The height of a row, in points. */
  var rowHeight: () -> CGFloat = { 1 }
  /** Whether swipes make rows. A touch is told of either way. */
  var takesSwipes = false {
    didSet {
      pan.isEnabled = takesSwipes
      if !takesSwipes { stopCoasting(ended: true) }
    }
  }

  private lazy var pan: UIPanGestureRecognizer = {
    let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
    pan.maximumNumberOfTouches = 1
    pan.isEnabled = false
    pan.delegate = self
    return pan
  }()
  private lazy var touch = TouchDown { [weak self] in
    self?.stopCoasting(ended: true)
    self?.onTouch?()
  }
  /** Rows the finger moved that make no whole row yet. */
  private var pending: CGFloat = 0
  private var coast: CADisplayLink?
  private var velocity: CGFloat = 0
  private var location = CGPoint.zero

  /** Lets `other` take a touch first: a swipe begins only once it failed. */
  func waits(for other: UIGestureRecognizer) {
    pan.require(toFail: other)
  }

  /** Takes swipes on `view`. */
  func attach(to view: UIView) {
    view.addGestureRecognizer(pan)
    view.addGestureRecognizer(touch)
  }

  /** Stops a swipe's rows, as when the terminal goes. */
  func stop() {
    stopCoasting(ended: false)
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    let velocity = pan.velocity(in: pan.view)
    return abs(velocity.y) > abs(velocity.x)
  }

  @objc private func panned(_ pan: UIPanGestureRecognizer) {
    location = pan.location(in: pan.view)
    switch pan.state {
    case .began:
      pending = 0
      move(by: pan.translation(in: pan.view).y, phase: .began)
    case .changed:
      move(by: pan.translation(in: pan.view).y, phase: .moved)
    case .ended:
      move(by: pan.translation(in: pan.view).y, phase: .ended)
      startCoasting(at: pan.velocity(in: pan.view).y)
    default:
      move(by: 0, phase: .ended)
    }
    pan.setTranslation(.zero, in: pan.view)
  }

  /** Sends the whole rows `points` make with what is pending, and keeps the rest. */
  private func move(by points: CGFloat, phase: SwipePhase) {
    pending += points / max(rowHeight(), 1)
    let rows = pending.rounded(.towardZero)
    pending -= rows
    // A phase that starts or ends a swipe goes even without a row: the program hears its edges.
    guard rows != 0 || phase != .moved && phase != .coasted else { return }
    onRows?(Int32(rows), phase, location)
  }

  private func startCoasting(at velocity: CGFloat) {
    guard abs(velocity) > Self.coastsFrom else { return }
    self.velocity = velocity
    move(by: 0, phase: .coastBegan)
    let link = CADisplayLink(target: self, selector: #selector(coasted(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    coast = link
  }

  @objc private func coasted(_ link: CADisplayLink) {
    let elapsed = link.targetTimestamp - link.timestamp
    velocity *= pow(UIScrollView.DecelerationRate.normal.rawValue, CGFloat(elapsed * 1000))
    guard abs(velocity) > Self.coastsFrom / 4 else { return stopCoasting(ended: true) }
    move(by: velocity * CGFloat(elapsed), phase: .coasted)
  }

  private func stopCoasting(ended: Bool) {
    guard let coast else { return }
    coast.invalidate()
    self.coast = nil
    if ended { move(by: 0, phase: .coastEnded) }
  }

  /** The speed, in points a second, from which a lifted finger lets the rows coast on. */
  private static let coastsFrom: CGFloat = 200
}

/**
 * Tells of each finger that comes down and recognizes nothing, so the views under it still get
 * the touch.
 */
final class TouchDown: UIGestureRecognizer {
  private let down: () -> Void

  init(down: @escaping () -> Void) {
    self.down = down
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    down()
    state = .failed
  }
}
