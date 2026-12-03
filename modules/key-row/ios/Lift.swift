import GlassLens
import UIKit

/**
 * A lens of clear glass that lifts out of a capsule under a finger, as the pill bar's does, and
 * shows the symbols it is over larger. Its host puts `outline` where the lens is, in the host's
 * points, and the lens draws over the host's neighbors from there.
 */
final class Lift {
  /** The capsule the lens stands over. */
  weak var capsule: UIView?
  /** The symbols on the capsule, each drawn in the middle of its view. The lens shows them larger
   * where it is over them, and their own views do not show there. */
  var symbols: [(image: UIImage, view: UIView)] = []
  /** Where the lens is and how large, as UIKit's springs move it. Not drawn: the lens draws it. */
  let outline = UIView()

  /** How much larger the lifted lens shows what it is over, as the pill bar's. */
  private static let zoom: CGFloat = 1.16
  /** How much larger the lens shows what it is over now, as its scale, also in the middle of a
   * spring. */
  private let power = UIView()
  private let lens = Lens()
  /** The lens's shape cut out of each symbol's view, where the lens draws the symbol. */
  private var holes: [CAShapeLayer] = []
  /** Counts the lifts and landings, so a lens that settles after the next lift began stays. */
  private var turns = 0

  /** Puts the lens in `host`, over the subviews it has now and under those it gets later. */
  init(in host: UIView) {
    outline.isUserInteractionEnabled = false
    outline.alpha = 0
    outline.addSubview(power)
    lens.look = { [weak self] in self?.sight() }
    host.addSubview(outline)
    host.addSubview(lens)
  }

  /** Gives the lens room to draw `reach` points past the host's edges, and its rim past that. */
  func reserve(_ reach: CGFloat, in host: UIView) {
    let out = reach + Lens.margin
    lens.frame = host.bounds.insetBy(dx: -out, dy: -out)
  }

  /**
   * Lifts the lens, or lets it down, with a little overshoot. `move` runs in the same spring, for
   * the host to put `outline` where the lens goes.
   */
  func lift(_ up: Bool, move: @escaping () -> Void = {}) {
    turns += 1
    let turn = turns
    if up { lens.start() }
    UIView.animate(
      springDuration: up ? 0.3 : 0.45, bounce: up ? 0.34 : 0.3,
      options: [.allowUserInteraction, .beginFromCurrentState]
    ) {
      move()
      self.power.transform = up ? CGAffineTransform(scaleX: Self.zoom, y: Self.zoom) : .identity
    }
    // At rest the glass is the capsule's; the lens's shows only lifted. Its glass goes once it has
    // shrunk onto the capsule, where what it shows matches what is under it.
    UIView.animate(
      withDuration: up ? 0.08 : 0.14, delay: up ? 0 : 0.2,
      options: [.curveEaseInOut, .beginFromCurrentState]
    ) {
      self.outline.alpha = up ? 1 : 0
    } completion: { _ in
      if !up, self.turns == turn { self.land() }
    }
  }

  /** Ends the lens's drawing and gives the symbols back to their views. */
  func land() {
    lens.stop()
    for (_, view) in symbols where holes.contains(where: { view.layer.mask === $0 }) {
      view.layer.mask = nil
    }
    holes = []
  }

  /**
   * What the lens shows this frame: its place, the capsule and the symbols, each where UIKit's
   * springs have them now. It also cuts the lens's shape out of the symbols' views, which the lens
   * draws, so the two change in the same frame.
   */
  private func sight() -> Lens.Look? {
    guard let onto = lens.layer.presentation(), let at = outline.layer.presentation(),
      let capsule = capsule?.layer.presentation()
    else { return nil }
    if holes.count != symbols.count {
      holes = symbols.map { _ in
        let hole = CAShapeLayer()
        hole.fillRule = .evenOdd
        return hole
      }
    }
    var names: [Lens.Name] = []
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for ((image, view), hole) in zip(symbols, holes) {
      guard let shown = view.layer.presentation() else { continue }
      let size = image.size
      let middle = shown.convert(CGPoint(x: shown.bounds.midX, y: shown.bounds.midY), to: onto)
      names.append(
        Lens.Name(
          .image(image),
          frame: CGRect(
            x: middle.x - size.width / 2, y: middle.y - size.height / 2, width: size.width,
            height: size.height),
          alpha: CGFloat(shown.opacity)))
      let shape = at.convert(at.bounds, to: shown)
      let path = CGMutablePath()
      path.addRect(shown.bounds.insetBy(dx: -1000, dy: -1000))
      let round = min(shape.width, shape.height) / 2
      if round > 0 { path.addRoundedRect(in: shape, cornerWidth: round, cornerHeight: round) }
      hole.path = path
      if view.layer.mask !== hole { view.layer.mask = hole }
    }
    CATransaction.commit()
    let now = (power.layer.presentation() ?? power.layer).affineTransform().a
    return Lens.Look(
      frame: at.convert(at.bounds, to: onto), capsule: capsule.convert(capsule.bounds, to: onto),
      zoom: now, lift: (now - 1) / (Self.zoom - 1), glass: CGFloat(at.opacity), names: names)
  }
}
