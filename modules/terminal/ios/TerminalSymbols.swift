import CoreGraphics
import Libspaceterm

/**
 * Box drawing, block elements, Braille, Powerline separators and sextants, drawn as the shapes
 * libspaceterm gives for them, which fill their cells as on SpaceTerm Desktop. Shapes lie on the
 * screen's pixels, so a cell's edges meet its neighbors' and a line runs on unbroken from cell to
 * cell.
 */
enum TerminalSymbols {
  /**
   * Draws `text` filling `cell` if it is one such character, and says whether it was. `scale` is
   * the screen's pixels per point; the context's origin lies on a pixel.
   */
  static func draw(
    _ text: String, in cell: CGRect, scale: CGFloat, color: CGColor, context: CGContext
  ) -> Bool {
    let left = (cell.minX * scale).rounded()
    let top = (cell.minY * scale).rounded()
    let width = max(1, Int((cell.maxX * scale).rounded() - left))
    let height = max(1, Int((cell.maxY * scale).rounded() - top))
    // A light line is a point thick.
    let light = max(1, Int(scale.rounded()))
    guard let shapes = shapes(text, width: width, height: height, light: light) else {
      return false
    }
    let point = { (x: Float, y: Float) in
      CGPoint(x: (left + CGFloat(x)) / scale, y: (top + CGFloat(y)) / scale)
    }
    let path = { (points: [SymbolPoint]) -> CGPath in
      let path = CGMutablePath()
      path.addLines(between: points.map { point($0.x, $0.y) })
      return path
    }
    for shape in shapes {
      switch shape {
      case .rect(let x, let y, let w, let h, let alpha):
        context.setFillColor(
          alpha == .max ? color : color.copy(alpha: color.alpha * CGFloat(alpha) / 255) ?? color)
        context.fill(
          CGRect(
            x: (left + CGFloat(x)) / scale, y: (top + CGFloat(y)) / scale,
            width: CGFloat(w) / scale, height: CGFloat(h) / scale))
      case .polygon(let points):
        context.setFillColor(color)
        context.addPath(path(points))
        context.closePath()
        context.fillPath()
      case .stroke(let points, let thickness):
        context.saveGState()
        context.clip(
          to: CGRect(
            x: left / scale, y: top / scale, width: CGFloat(width) / scale,
            height: CGFloat(height) / scale))
        context.setStrokeColor(color)
        context.setLineWidth(CGFloat(thickness) / scale)
        context.addPath(path(points))
        context.strokePath()
        context.restoreGState()
      }
    }
    return true
  }

  /**
   * The shapes for `text` in a cell `width` by `height` pixels, or `nil` for text that is not one
   * such character, each asked of libspaceterm once.
   */
  private static func shapes(_ text: String, width: Int, height: Int, light: Int)
    -> [SymbolShape]?
  {
    let key = Key(text: text, width: width, height: height, light: light)
    if let kept = known[key] { return kept }
    let shapes = symbolShapes(
      text: text, width: UInt16(clamping: width), height: UInt16(clamping: height),
      light: UInt16(clamping: light))
    // Text that is no symbol has no end, so what is kept starts over past a bound.
    if known.count >= limit { known.removeAll(keepingCapacity: true) }
    known[key] = .some(shapes)
    return shapes
  }

  private struct Key: Hashable {
    let text: String
    let width: Int
    let height: Int
    let light: Int
  }

  private static var known: [Key: [SymbolShape]?] = [:]
  private static let limit = 2048
}
