import CoreGraphics

/**
 * Box drawing, block elements, Braille, Powerline separators and sextants, drawn as shapes that
 * fill their cells, as SpaceTerm Desktop draws them: a font's glyphs for them stop short of a cell
 * stretched taller than the font, so borders would break between rows. Shapes lie on the screen's
 * pixels, so a cell's edges meet its neighbors' and a line runs on unbroken from cell to cell.
 */
enum TerminalSymbols {
  /**
   * Draws `text` filling `cell` if it is one such character, and says whether it was. `scale` is
   * the screen's pixels per point; the context's origin lies on a pixel.
   */
  static func draw(
    _ text: String, in cell: CGRect, scale: CGFloat, color: CGColor, context: CGContext
  ) -> Bool {
    var scalars = text.unicodeScalars.makeIterator()
    guard let scalar = scalars.next(), scalars.next() == nil else { return false }
    let code = scalar.value
    guard
      (0x2500...0x259f).contains(code) || (0x2800...0x28ff).contains(code)
        || (0xe0b0...0xe0bf).contains(code) || (0x1fb00...0x1fb3b).contains(code)
    else { return false }
    let cell = PixelCell(cell, scale: scale, color: color, context: context)
    switch code {
    case 0x2500...0x257f: cell.boxDrawing(code)
    case 0x2580...0x259f: cell.blockElement(code)
    case 0x2800...0x28ff: cell.braille(UInt8(code - 0x2800))
    case 0xe0b0...0xe0bf: cell.powerline(code)
    default: cell.sextant(Int(code - 0x1fb00))
    }
    return true
  }
}

/** A cell in whole pixels from its top-left, and the shapes drawn into it. */
private struct PixelCell {
  let left: CGFloat
  let top: CGFloat
  let width: Int
  let height: Int
  let scale: CGFloat
  let color: CGColor
  let context: CGContext
  /** A light line's thickness: a point, in pixels. */
  let light: Int

  init(_ cell: CGRect, scale: CGFloat, color: CGColor, context: CGContext) {
    left = (cell.minX * scale).rounded()
    top = (cell.minY * scale).rounded()
    width = max(1, Int((cell.maxX * scale).rounded() - left))
    height = max(1, Int((cell.maxY * scale).rounded() - top))
    self.scale = scale
    self.color = color
    self.context = context
    light = max(1, Int(scale.rounded()))
  }

  private func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
    CGPoint(x: (left + x) / scale, y: (top + y) / scale)
  }

  /** Fills pixels from `x`, `y`, cut at the cell's edges, at `alpha` of the color's own. */
  private func rect(_ x: Int, _ y: Int, _ w: Int, _ h: Int, alpha: CGFloat = 1) {
    let w = min(w, width - x)
    let h = min(h, height - y)
    guard w > 0, h > 0 else { return }
    context.setFillColor(alpha == 1 ? color : color.copy(alpha: color.alpha * alpha) ?? color)
    context.fill(
      CGRect(
        x: (left + CGFloat(x)) / scale, y: (top + CGFloat(y)) / scale, width: CGFloat(w) / scale,
        height: CGFloat(h) / scale))
  }

  /** Fills the triangle `a`, `b`, `c`, in pixels. */
  private func triangle(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint) {
    context.setFillColor(color)
    context.beginPath()
    context.move(to: point(a.x, a.y))
    context.addLine(to: point(b.x, b.y))
    context.addLine(to: point(c.x, c.y))
    context.closePath()
    context.fillPath()
  }

  /** Strokes a light line from `a` through `b` and on to `c`, in pixels, cut at the cell. */
  private func stroke(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint? = nil) {
    context.saveGState()
    context.clip(
      to: CGRect(
        origin: point(0, 0),
        size: CGSize(width: CGFloat(width) / scale, height: CGFloat(height) / scale)))
    context.setStrokeColor(color)
    context.setLineWidth(CGFloat(light) / scale)
    context.beginPath()
    context.move(to: point(a.x, a.y))
    context.addLine(to: point(b.x, b.y))
    if let c { context.addLine(to: point(c.x, c.y)) }
    context.strokePath()
    context.restoreGState()
  }

  // MARK: Box drawing

  func boxDrawing(_ code: UInt32) {
    switch code {
    case 0x2504, 0x2505, 0x2508, 0x2509, 0x254c, 0x254d:
      let count = code <= 0x2505 ? 3 : code <= 0x2509 ? 4 : 2
      horizontalDashes(count, thickness: code % 2 == 1 ? light * 2 : light)
    case 0x2506, 0x2507, 0x250a, 0x250b, 0x254e, 0x254f:
      let count = code <= 0x2507 ? 3 : code <= 0x250b ? 4 : 2
      verticalDashes(count, thickness: code % 2 == 1 ? light * 2 : light)
    case 0x2571: diagonals(rising: true, falling: false)
    case 0x2572: diagonals(rising: false, falling: true)
    case 0x2573: diagonals(rising: true, falling: true)
    default:
      let encoded = boxLines[Int(code - 0x2500)]
      for direction in 0..<4 {
        line(direction: direction, style: Int(encoded >> (direction * 2)) & 0x03)
      }
    }
  }

  /**
   * One arm of a line from the cell's middle: up, right, down or left for `direction` 0 to 3, light,
   * heavy or double for `style` 1 to 3. An arm overlaps the middle, so arms meet without a notch.
   */
  private func line(direction: Int, style: Int) {
    guard (1...3).contains(style) else { return }
    let thickness = style == 2 ? light * 2 : light
    let half = thickness / 2
    let centerX = width / 2
    let centerY = height / 2
    // A double line is two light ones either side of the middle.
    for index in 0..<(style == 3 ? 2 : 1) {
      let offset = style == 3 ? (index == 0 ? -light * 2 : light) : 0
      switch direction {
      case 0:
        rect(max(0, centerX + offset - half), 0, thickness, height / 2 + light)
      case 1:
        let x = max(0, centerX - light)
        rect(x, max(0, centerY + offset - half), width - x, thickness)
      case 2:
        let y = max(0, centerY - light)
        rect(max(0, centerX + offset - half), y, thickness, height - y)
      default:
        rect(0, max(0, centerY + offset - half), width / 2 + light, thickness)
      }
    }
  }

  private func horizontalDashes(_ count: Int, thickness: Int) {
    let gap = max(1, thickness)
    let segment = max(1, max(0, width - gap * (count - 1)) / count)
    let y = max(0, height - thickness) / 2
    for index in 0..<count {
      let x = index * (segment + gap)
      rect(x, y, index + 1 == count ? width - x : segment, thickness)
    }
  }

  private func verticalDashes(_ count: Int, thickness: Int) {
    let gap = max(1, thickness)
    let segment = max(1, max(0, height - gap * (count - 1)) / count)
    let x = max(0, width - thickness) / 2
    for index in 0..<count {
      let y = index * (segment + gap)
      rect(x, y, thickness, index + 1 == count ? height - y : segment)
    }
  }

  private func diagonals(rising: Bool, falling: Bool) {
    let (w, h) = (CGFloat(width), CGFloat(height))
    if rising { stroke(CGPoint(x: w, y: 0), CGPoint(x: 0, y: h)) }
    if falling { stroke(CGPoint(x: 0, y: 0), CGPoint(x: w, y: h)) }
  }

  // MARK: Block elements

  func blockElement(_ code: UInt32) {
    let fraction = { (total: Int, numerator: Int, denominator: Int) in
      (total * numerator + denominator / 2) / denominator
    }
    switch code {
    case 0x2580: rect(0, 0, width, fraction(height, 1, 2))
    case 0x2581...0x2587:
      let filled = fraction(height, Int(code - 0x2580), 8)
      rect(0, height - filled, width, filled)
    case 0x2588: rect(0, 0, width, height)
    case 0x2589...0x258f: rect(0, 0, fraction(width, Int(0x2590 - code), 8), height)
    case 0x2590:
      let filled = fraction(width, 1, 2)
      rect(width - filled, 0, filled, height)
    case 0x2591: rect(0, 0, width, height, alpha: 64 / 255)
    case 0x2592: rect(0, 0, width, height, alpha: 128 / 255)
    case 0x2593: rect(0, 0, width, height, alpha: 192 / 255)
    case 0x2594: rect(0, 0, width, fraction(height, 1, 8))
    case 0x2595:
      let filled = fraction(width, 1, 8)
      rect(width - filled, 0, filled, height)
    default:
      let mask = quadrants[Int(code - 0x2596)]
      let (middleX, middleY) = (width / 2, height / 2)
      if mask & 1 != 0 { rect(0, 0, middleX, middleY) }
      if mask & 2 != 0 { rect(middleX, 0, width - middleX, middleY) }
      if mask & 4 != 0 { rect(0, middleY, middleX, height - middleY) }
      if mask & 8 != 0 { rect(middleX, middleY, width - middleX, height - middleY) }
    }
  }

  // MARK: Braille, Powerline and sextants

  func braille(_ pattern: UInt8) {
    let dot = max(1, min(width / 4, height / 8))
    for (bit, (column, row)) in brailleDots.enumerated() where pattern & (1 << bit) != 0 {
      let x = width * (column * 2 + 1) / 4
      let y = height * (row * 2 + 1) / 8
      rect(max(0, x - dot / 2), max(0, y - dot / 2), dot, dot)
    }
  }

  func powerline(_ code: UInt32) {
    let (w, h) = (CGFloat(width), CGFloat(height))
    let (topLeft, topRight) = (CGPoint(x: 0, y: 0), CGPoint(x: w, y: 0))
    let (bottomLeft, bottomRight) = (CGPoint(x: 0, y: h), CGPoint(x: w, y: h))
    let (middleLeft, middleRight) = (CGPoint(x: 0, y: h / 2), CGPoint(x: w, y: h / 2))
    switch code {
    case 0xe0b0: triangle(topLeft, middleRight, bottomLeft)
    case 0xe0b1, 0xe0b5, 0xe0b7: stroke(topLeft, middleRight, bottomLeft)
    case 0xe0b2: triangle(topRight, middleLeft, bottomRight)
    case 0xe0b3: stroke(topRight, middleLeft, bottomRight)
    case 0xe0b4, 0xe0b6: rect(0, 0, width, height)
    case 0xe0b8: triangle(topLeft, bottomRight, bottomLeft)
    case 0xe0ba: triangle(topRight, bottomRight, bottomLeft)
    case 0xe0bc: triangle(topLeft, topRight, bottomLeft)
    case 0xe0be: triangle(topLeft, topRight, bottomRight)
    case 0xe0b9, 0xe0bf: stroke(topLeft, bottomRight)
    default: stroke(topRight, bottomLeft)
    }
  }

  /** Sextant `index` of U+1FB00 to U+1FB3B, which leave out the empty, half and full patterns. */
  func sextant(_ index: Int) {
    let pattern = index + index / 0x14 + 1
    let middleX = width / 2
    let (first, second) = (height / 3, height * 2 / 3)
    for row in 0..<3 {
      let y = row == 0 ? 0 : row == 1 ? first : second
      let h = (row == 0 ? first : row == 1 ? second : height) - y
      if pattern & (1 << (row * 2)) != 0 { rect(0, y, middleX, h) }
      if pattern & (1 << (row * 2 + 1)) != 0 { rect(middleX, y, width - middleX, h) }
    }
  }
}

/**
 * The arms of each character from U+2500, two bits a direction from the lowest: up, right, down,
 * left, each none, light, heavy or double. The rounded corners draw as square ones, as on Desktop.
 */
private let boxLines: [UInt8] = [
  0x44, 0x88, 0x11, 0x22, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x14, 0x18, 0x24, 0x28,
  0x50, 0x90, 0x60, 0xa0, 0x05, 0x09, 0x06, 0x0a, 0x41, 0x81, 0x42, 0x82, 0x15, 0x19, 0x16, 0x25,
  0x26, 0x1a, 0x29, 0x2a, 0x51, 0x91, 0x52, 0x61, 0x62, 0x92, 0xa1, 0xa2, 0x54, 0x94, 0x58, 0x98,
  0x64, 0xa4, 0x68, 0xa8, 0x45, 0x85, 0x49, 0x89, 0x46, 0x86, 0x4a, 0x8a, 0x55, 0x95, 0x59, 0x99,
  0x56, 0x65, 0x66, 0x96, 0x5a, 0xa5, 0x69, 0x9a, 0xa9, 0xa6, 0x6a, 0xaa, 0x00, 0x00, 0x00, 0x00,
  0xcc, 0x33, 0x1c, 0x34, 0x3c, 0xd0, 0x70, 0xf0, 0x0d, 0x07, 0x0f, 0xc1, 0x43, 0xc3, 0x1d, 0x37,
  0x3f, 0xd1, 0x73, 0xf3, 0xdc, 0x74, 0xfc, 0xcd, 0x47, 0xcf, 0xdd, 0x77, 0xff, 0x14, 0x50, 0x41,
  0x05, 0x00, 0x00, 0x00, 0x40, 0x01, 0x04, 0x10, 0x80, 0x02, 0x08, 0x20, 0x48, 0x21, 0x84, 0x12,
]

/** The quadrants of U+2596 to U+259F, a bit each: top left, top right, bottom left, bottom right. */
private let quadrants: [UInt8] = [
  0b0100, 0b1000, 0b0001, 0b1101, 0b1001, 0b0111, 0b1011, 0b0010, 0b0110, 0b1110,
]

/** Braille dots 1 to 8, in the order of a pattern's bits: their column and row in the cell. */
private let brailleDots = [(0, 0), (0, 1), (0, 2), (1, 0), (1, 1), (1, 2), (0, 3), (1, 3)]
