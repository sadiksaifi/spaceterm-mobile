import CoreText
import Libspaceterm
import UIKit

/** The terminal's fonts and the size of one cell, in points. */
struct CellMetrics: Equatable {
  let regular: CTFont
  let bold: CTFont
  let italic: CTFont
  let boldItalic: CTFont
  let width: CGFloat
  let height: CGFloat
  /** From a cell's top to its text's baseline. */
  let baseline: CGFloat

  init(size: CGFloat) {
    regular = UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
    bold = UIFont.monospacedSystemFont(ofSize: size, weight: .bold)
    italic = CTFontCreateCopyWithSymbolicTraits(regular, size, nil, .traitItalic, .traitItalic)
      ?? regular
    boldItalic = CTFontCreateCopyWithSymbolicTraits(bold, size, nil, .traitItalic, .traitItalic)
      ?? bold
    var glyph = CGGlyph(0)
    var character = UniChar(UInt8(ascii: "M"))
    CTFontGetGlyphsForCharacters(regular, &character, &glyph, 1)
    width = CTFontGetAdvancesForGlyphs(regular, .horizontal, &glyph, nil, 1)
    let ascent = CTFontGetAscent(regular)
    let descent = CTFontGetDescent(regular)
    // Whole points, so rows meet on pixel boundaries.
    height = ceil((ascent + descent + CTFontGetLeading(regular)) * 1.1)
    baseline = ((height - ascent - descent) / 2 + ascent).rounded()
  }

  func font(bold isBold: Bool, italic isItalic: Bool) -> CTFont {
    switch (isBold, isItalic) {
    case (false, false): regular
    case (true, false): bold
    case (false, true): italic
    case (true, true): boldItalic
    }
  }
}

/**
 * Draws a terminal's lines, one layer per line, wherever the view's top is, fractions of a row
 * included, so the lines move point by point. A new screen redraws only the lines it changes. A
 * screen wider than the view is cut at its right edge. With no screen it draws nothing.
 */
final class TerminalCanvas: UIView {
  var metrics = CellMetrics(size: 13) {
    didSet { relayout() }
  }
  var inset = UIEdgeInsets.zero {
    didSet { relayout() }
  }
  /**
   * Where the lines show whole from: they fade out above it, over `fadeHeight`, into the header
   * that ends there. The system's scroll edge effect would reach past it, over the first line.
   */
  var fade: CGFloat = 0 {
    didSet { if fade != oldValue { setNeedsLayout() } }
  }
  /** Told when the grid that fits may have changed. */
  var onGrid: (() -> Void)?
  /** Holds the lines, so they fade and the background stays whole behind them. */
  private let fading = CALayer()
  private let fadeMask = CAGradientLayer()
  private static let fadeHeight: CGFloat = 48

  private(set) var screen: TerminalScreen?
  /** The layer of each line drawn, and layers no line uses now. */
  private var rows: [UInt64: RowLayer] = [:]
  private var spare: [RowLayer] = []
  /** The line at the view's top: a fraction shows only part of that line. */
  private var top: Double = 0

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    clipsToBounds = true
    isUserInteractionEnabled = false
    // Eased, so the lines thin out gently and are gone under the header's controls.
    fadeMask.colors = [0, 0.08, 0.3, 0.65, 1].map { UIColor(white: 0, alpha: $0).cgColor }
    fading.mask = fadeMask
    layer.addSublayer(fading)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /** The grid that fits, or `nil` without room for a terminal. */
  var grid: TerminalSize? {
    let width = bounds.width - inset.left - inset.right
    let height = bounds.height - inset.top - inset.bottom
    let columns = Int(width / metrics.width)
    let lines = Int(height / metrics.height)
    guard columns >= 2, lines >= 2 else { return nil }
    let scale = window?.screen.scale ?? traitCollection.displayScale
    return TerminalSize(
      columns: UInt16(min(columns, Int(UInt16.max))), rows: UInt16(min(lines, Int(UInt16.max))),
      cellWidth: UInt16((metrics.width * scale).rounded()),
      cellHeight: UInt16((metrics.height * scale).rounded()))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    placeRows()
    placeFade()
    onGrid?()
  }

  private func placeFade() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fading.frame = bounds
    fadeMask.frame = fading.bounds
    let height = max(bounds.height, 1)
    let start = max(0, fade - Self.fadeHeight) / height
    let end = max(0, fade) / height
    fadeMask.locations = (0..<5).map { step in
      NSNumber(value: Double(start + (end - start) * CGFloat(step) / 4))
    }
    CATransaction.commit()
  }

  /** The cell under `point`, in cells from the screen's top-left, fractions included. */
  func cell(at point: CGPoint) -> (column: Float, row: Float) {
    let column = (point.x - inset.left) / metrics.width
    let screenTop = Double(screen?.place.screen ?? 0)
    let row = Double((point.y - inset.top) / metrics.height) + top - screenTop
    return (Float(max(0, column)), Float(max(0, row)))
  }

  /** Shows the lines from `top`, the line at the view's top, fractions included. */
  func scroll(to top: Double) {
    guard top != self.top else { return }
    self.top = top
    placeRows()
  }

  /** Shows `next`, redrawing only the lines it changes. */
  func show(_ next: TerminalScreen?) {
    let previous = screen
    screen = next
    backgroundColor = next.map { color($0.background) } ?? .clear
    guard let next else {
      rows.values.forEach { $0.removeFromSuperlayer() }
      rows = [:]
      spare = []
      return
    }
    let redrawn =
      previous?.columns != next.columns || previous?.background != next.background
      || previous?.place.epoch != next.place.epoch
    let lines = next.first..<next.first + UInt64(next.lines.count)
    for (line, row) in rows where !lines.contains(line) {
      row.isHidden = true
      spare.append(row)
      rows[line] = nil
    }
    // Lines the cursor leaves or comes to redraw with the lines whose cells changed.
    var cursorLines = Set<UInt64>()
    if previous?.cursor != next.cursor {
      if let line = previous?.cursor?.line { cursorLines.insert(line) }
      if let line = next.cursor?.line { cursorLines.insert(line) }
    }
    let scale = window?.screen.scale ?? traitCollection.displayScale
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for line in lines {
      if let row = rows[line] {
        if redrawn || cursorLines.contains(line) || previous?.line(line) != next.line(line) {
          row.setNeedsDisplay()
        }
        continue
      }
      let row = spare.popLast() ?? RowLayer(canvas: self)
      if row.superlayer == nil { fading.addSublayer(row) }
      row.line = line
      row.isHidden = false
      row.contentsScale = scale
      rows[line] = row
      row.setNeedsDisplay()
    }
    CATransaction.commit()
    placeRows()
  }

  private func relayout() {
    placeRows()
    rows.values.forEach { $0.setNeedsDisplay() }
    setNeedsLayout()
  }

  /**
   * Places each line from the view's top. The offset from it is rounded to the screen's pixels,
   * as a scroll view's is, so text stays sharp while it moves.
   */
  private func placeRows() {
    let scale = window?.screen.scale ?? traitCollection.displayScale
    let height = Double(metrics.height)
    let offset = (top * height * Double(scale)).rounded() / Double(scale)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for (line, row) in rows {
      row.contentsScale = scale
      row.frame = CGRect(
        x: 0, y: inset.top + CGFloat(Double(line) * height - offset), width: bounds.width,
        height: metrics.height)
    }
    CATransaction.commit()
  }

  /** Draws line `number` into `context`, the line's own, from its top-left. */
  fileprivate func draw(line number: UInt64, in context: CGContext) {
    guard let screen, let line = screen.line(number) else { return }
    let cell = metrics
    let x = { (column: UInt16) in self.inset.left + CGFloat(column) * cell.width }
    let span = { (start: UInt16, length: UInt16) in
      CGRect(x: x(start), y: 0, width: CGFloat(length) * cell.width, height: cell.height)
    }
    for background in line.backgrounds {
      context.setFillColor(cgColor(background.color))
      context.fill(span(background.start, background.len))
    }
    let thickness = max(1, (cell.height / 16).rounded())
    let drawLines = { (kinds: Set<LineKind>) in
      for drawn in line.lines where kinds.contains(drawn.kind) {
        var rect = span(drawn.start, drawn.len)
        switch drawn.kind {
        case .underline: rect.origin.y = cell.baseline + thickness
        case .overline: rect.origin.y = 0
        case .strikethrough: rect.origin.y = (cell.baseline * 0.65).rounded()
        }
        rect.size.height = thickness
        context.setFillColor(cgColor(drawn.color))
        context.fill(rect)
      }
    }
    drawLines([.underline, .overline])
    // Core Text draws upward from the baseline; the layer's context runs downward.
    context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    for run in line.text {
      draw(
        run.text, at: x(run.column), perCell: run.perCell, color: run.color,
        font: cell.font(bold: run.bold, italic: run.italic), in: context)
    }
    drawLines([.strikethrough])
    if let cursor = screen.cursor, cursor.line == number {
      let rect = span(cursor.column, cursor.width)
      context.setFillColor(cgColor(cursor.color))
      switch cursor.shape {
      case .block:
        context.fill(rect)
        draw(
          cursor.text, at: rect.minX, perCell: false, color: cursor.textColor,
          font: cell.font(bold: cursor.bold, italic: cursor.italic), in: context)
      case .bar:
        context.fill(CGRect(x: rect.minX, y: 0, width: thickness * 2, height: cell.height))
      case .underline:
        context.fill(
          CGRect(x: rect.minX, y: cell.height - thickness * 2, width: rect.width, height: thickness * 2))
      case .hollowBlock:
        context.setStrokeColor(cgColor(cursor.color))
        context.setLineWidth(thickness)
        context.stroke(rect.insetBy(dx: thickness / 2, dy: thickness / 2))
      }
    }
  }

  /**
   * Draws `text` from `x`. Per cell, each character takes the next column, its glyph from `font`
   * where it has one and from a font that has it otherwise. Else the text is shaped as a whole.
   */
  private func draw(
    _ text: String, at x: CGFloat, perCell: Bool, color: UInt32, font: CTFont,
    in context: CGContext
  ) {
    guard !text.isEmpty else { return }
    let baseline = metrics.baseline
    let fill = cgColor(color)
    guard perCell else {
      return drawShaped(text, at: CGPoint(x: x, y: baseline), font: font, color: fill, in: context)
    }
    var glyphs: [CGGlyph] = []
    // In text space, which the flipped text matrix turns upside down.
    var positions: [CGPoint] = []
    for (column, scalar) in text.unicodeScalars.enumerated() {
      guard scalar != " " else { continue }
      let point = CGPoint(x: x + CGFloat(column) * metrics.width, y: baseline)
      var units = Array(String(scalar).utf16)
      var glyph = [CGGlyph](repeating: 0, count: units.count)
      if units.count == 1, CTFontGetGlyphsForCharacters(font, &units, &glyph, 1) {
        glyphs.append(glyph[0])
        positions.append(CGPoint(x: point.x, y: -point.y))
      } else {
        drawShaped(String(scalar), at: point, font: font, color: fill, in: context)
      }
    }
    guard !glyphs.isEmpty else { return }
    // The text position is the text matrix's offset, which a shaped character leaves moved.
    context.textPosition = .zero
    context.setFillColor(fill)
    CTFontDrawGlyphs(font, glyphs, positions, glyphs.count, context)
  }

  /** Draws `text` shaped by Core Text, with fallback fonts for what `font` lacks. */
  private func drawShaped(
    _ text: String, at point: CGPoint, font: CTFont, color: CGColor, in context: CGContext
  ) {
    let attributes: [NSAttributedString.Key: Any] = [
      NSAttributedString.Key(kCTFontAttributeName as String): font,
      NSAttributedString.Key(kCTForegroundColorAttributeName as String): color,
    ]
    let line = CTLineCreateWithAttributedString(
      NSAttributedString(string: text, attributes: attributes))
    context.textPosition = point
    CTLineDraw(line, context)
  }
}

/** One line of the canvas, which draws itself when its cells change. */
private final class RowLayer: CALayer {
  weak var canvas: TerminalCanvas?
  var line: UInt64 = 0

  init(canvas: TerminalCanvas) {
    self.canvas = canvas
    super.init()
    isOpaque = false
    needsDisplayOnBoundsChange = true
  }

  override init(layer: Any) {
    let other = layer as? RowLayer
    canvas = other?.canvas
    line = other?.line ?? 0
    super.init(layer: layer)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  // A row changes in place: no fade.
  override func action(forKey event: String) -> (any CAAction)? { nil }

  override func draw(in context: CGContext) {
    canvas?.draw(line: line, in: context)
  }
}

/** `0xRRGGBBAA` as a color. */
private func cgColor(_ rgba: UInt32) -> CGColor {
  CGColor(
    srgbRed: CGFloat((rgba >> 24) & 0xff) / 255, green: CGFloat((rgba >> 16) & 0xff) / 255,
    blue: CGFloat((rgba >> 8) & 0xff) / 255, alpha: CGFloat(rgba & 0xff) / 255)
}

private func color(_ rgba: UInt32) -> UIColor {
  UIColor(cgColor: cgColor(rgba))
}

extension TerminalScreen {
  /** Line `number`, if the screen carries it. */
  fileprivate func line(_ number: UInt64) -> TerminalLine? {
    guard number >= first, number - first < UInt64(lines.count) else { return nil }
    return lines[Int(number - first)]
  }
}
