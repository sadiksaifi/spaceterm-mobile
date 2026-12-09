import Libspaceterm
import UIKit

/**
 * Turns touches on a terminal into the program's wheel and mouse. A vertical swipe makes whole
 * rows for the program that asked for the wheel, as a scroll view would move its content: a finger
 * moving down asks for older rows. After the finger lifts, the rows keep coming as the swipe slows,
 * at the system's scroll deceleration, until a touch stops them. A program that tracks the mouse
 * takes a tap as a click, and any other drag as a drag of its button from where the finger came
 * down. Otherwise a horizontal swipe is left to the gestures around the terminal, as one that
 * lands at the screen's left edge always is, for the swipe back from it. It also tells of each
 * finger that comes down on the terminal.
 */
final class TerminalSwipe: NSObject, UIGestureRecognizerDelegate {
  /** Told of each swipe's rows, positive toward older ones, and where the finger is. */
  var onRows: ((Int32, SwipePhase, CGPoint) -> Void)?
  /** Told of each tap for the program, where it landed. */
  var onTap: ((CGPoint) -> Void)?
  /** Told of each drag for the program as it presses, moves and lets go, and where. */
  var onDrag: ((PointerPhase, CGPoint) -> Void)?
  /** Told of each finger that comes down, and where, in the view's coordinates. */
  var onTouch: ((CGPoint) -> Void)?
  /** The height of a row, in points. */
  var rowHeight: () -> CGFloat = { 1 }
  /** Whether swipes make rows. A touch is told of either way. */
  var takesSwipes = false {
    didSet {
      pan.isEnabled = takesSwipes || takesPointer || dragging
      if !takesSwipes { stopCoasting(ended: true) }
    }
  }
  /** Whether taps and drags go to the program. A drag under way goes on to its end. */
  var takesPointer = false {
    didSet {
      tap.isEnabled = takesPointer
      pan.isEnabled = takesSwipes || takesPointer || dragging
    }
  }
  /** Whether the last touch caught the rows coasting, so it taps nothing. */
  private(set) var caught = false

  private lazy var pan: UIPanGestureRecognizer = {
    let pan = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
    pan.maximumNumberOfTouches = 1
    pan.isEnabled = false
    pan.delegate = self
    return pan
  }()
  private lazy var tap: UITapGestureRecognizer = {
    let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
    tap.isEnabled = false
    tap.delegate = self
    return tap
  }()
  private lazy var touch = TouchDown { [weak self] at in
    guard let self else { return }
    landed = at
    caught = coast != nil
    stopCoasting(ended: true)
    onTouch?(at)
  }
  /** The pan under way is a drag for the program, not a swipe. */
  private var dragging = false
  /** Where the last finger came down, which a drag presses at. */
  private var landed = CGPoint.zero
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
    view.addGestureRecognizer(tap)
    view.addGestureRecognizer(touch)
  }

  /** Stops a swipe's rows, as when the terminal goes. */
  func stop() {
    stopCoasting(ended: false)
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard recognizer === pan else { return true }
    let velocity = pan.velocity(in: pan.view)
    let vertical = abs(velocity.y) > abs(velocity.x)
    let fromEdge = pan.view.map { $0.convert(landed, to: nil).x <= Self.edge } ?? false
    dragging = !(vertical && takesSwipes) && takesPointer && !fromEdge
    return vertical && takesSwipes || dragging
  }

  // A tap for the program still raises the keyboard, as a click on Desktop focuses the Pane too.
  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    recognizer === tap && other is UITapGestureRecognizer
  }

  @objc private func tapped(_ tap: UITapGestureRecognizer) {
    onTap?(tap.location(in: tap.view))
  }

  @objc private func panned(_ pan: UIPanGestureRecognizer) {
    location = pan.location(in: pan.view)
    if dragging { return drag(pan) }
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

  /** Presses where the finger came down, moves with it, and lets go where it lifts. */
  private func drag(_ pan: UIPanGestureRecognizer) {
    switch pan.state {
    case .began:
      onDrag?(.press, landed)
      onDrag?(.motion, location)
    case .changed:
      onDrag?(.motion, location)
    default:
      onDrag?(.release, location)
      dragging = false
      pan.isEnabled = takesSwipes || takesPointer
    }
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
  /**
   * How far from the screen's left edge a drag lands and is left to the swipe back from that edge,
   * the system's or the one that zooms a Pane screen out: as far as that one reaches, `EDGE_SWIPE`.
   */
  private static let edge: CGFloat = 36
}

/**
 * Tells of each finger that comes down and recognizes nothing, so the views under it still get
 * the touch.
 */
final class TouchDown: UIGestureRecognizer {
  /** Told where the finger came down, in the view's coordinates. */
  private let down: (CGPoint) -> Void

  init(down: @escaping (CGPoint) -> Void) {
    self.down = down
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    down(touches.first?.location(in: view) ?? .zero)
    state = .failed
  }
}
