import Libspaceterm
import UIKit

/**
 * Opens the web link a tap lands on, as a tap on a link in iOS text does, and shows the whole link
 * pressed while the finger is on it. The finger moving away, or staying as long as a touch and hold
 * takes to select text, lets the link go, so a swipe scrolls and a hold selects as anywhere else.
 * The terminal names the link a touch came down on with `press`: a touch that ends a glide or comes
 * with a Selection or the edit menu presses none. It recognizes nothing, so the other gestures on
 * the terminal still get each touch.
 */
final class LinkTap: UIGestureRecognizer {
  /** Told of the link a tap opens. */
  var onOpen: ((TerminalLink) -> Void)?
  /** Told of the link to show pressed, and with `nil` that none is. */
  var onPressed: ((TerminalLink?) -> Void)?

  /** The link under the finger, until it lifts, moves away or holds. */
  private var pressed: TerminalLink?
  private var landed: CGPoint?
  private var holding: Timer?

  init() {
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesBegan = false
    delaysTouchesEnded = false
  }

  /** Presses `link`, which the finger that just came down is on. */
  func press(_ link: TerminalLink) {
    pressed = link
    onPressed?(link)
    holding?.invalidate()
    holding = Timer.scheduledTimer(withTimeInterval: Self.holds, repeats: false) { [weak self] _ in
      self?.release()
    }
  }

  // A second finger is no tap on a link, whether it comes with the first or after it.
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    guard touches.count == 1, let touch = touches.first, landed == nil else { return release() }
    landed = touch.location(in: view)
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let landed, let point = touches.first?.location(in: view) else { return }
    if hypot(point.x - landed.x, point.y - landed.y) > Self.reach { release() }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    let others = (event.allTouches ?? []).subtracting(touches)
    let link = others.contains { $0.phase != .ended && $0.phase != .cancelled } ? nil : pressed
    release()
    if let link { onOpen?(link) }
    state = .failed
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    release()
    state = .failed
  }

  override func reset() {
    release()
    landed = nil
  }

  private func release() {
    holding?.invalidate()
    holding = nil
    guard pressed != nil else { return }
    pressed = nil
    onPressed?(nil)
  }

  /** How long a finger stays before it selects text instead, as a touch and hold does. */
  private static let holds: TimeInterval = 0.5
  /** How far a finger moves before it is no longer a tap, as a touch and hold allows. */
  private static let reach: CGFloat = 10
}
