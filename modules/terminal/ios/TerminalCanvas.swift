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
 * Draws a terminal's screen from the top-left, one layer per row, so a new screen redraws only
 * the rows that changed. A screen wider than the view is cut at its right edge. One taller, as
 * while the keyboard covers part of the grid or a client with a larger grid is the Session's
 * Active Client, scrolls to keep the cursor's row in view. With no screen it draws nothing.
 */
final class TerminalCanvas: UIView {
  var metrics = CellMetrics(size: 13) {
    didSet { relayout() }
  }
  var inset = UIEdgeInsets.zero {
    didSet { relayout() }
  }
  /**
   * The height the grid fills, which can be more than the canvas's while the keyboard covers part
   * of it. A grid that fit only above the keyboard would resize the Terminal Session each time the
   * keyboard came or went, and a shell redraws its prompt on every resize. Zero fills the canvas.
   */
  var gridHeight: CGFloat = 0 {
    didSet { if gridHeight != oldValue { onGrid?() } }
  }
  /** Told when the grid that fits may have changed. */
  var onGrid: (() -> Void)?

  private var screen: TerminalScreen?
  private var rows: [RowLayer] = []
  /** The screen's row at the view's top. */
  private var firstRow = 0

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    clipsToBounds = true
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /** The grid that fits, or `nil` without room for a terminal. */
  var grid: TerminalSize? {
    let width = bounds.width - inset.left - inset.right
    let height = (gridHeight > 0 ? gridHeight : bounds.height) - inset.top - inset.bottom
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
    firstRow = firstRow(of: screen)
    placeRows()
    onGrid?()
  }

  /**
   * The row at the top that keeps the cursor's row in view. A hidden cursor leaves the rows shown
   * where they are, as a program that hides it may still draw near the top, and so does a view
   * scrolled back through history, which moves by its own rows.
   */
  private func firstRow(of screen: TerminalScreen?) -> Int {
    guard let screen else { return 0 }
    let fits = max(1, Int((bounds.height - inset.top) / metrics.height))
    let rows = Int(screen.rows)
    guard rows > fits else { return 0 }
    let cursor = screen.scrolled ? nil : screen.cursor
    let top = cursor.map { Int($0.row) + 1 - fits } ?? firstRow
    return min(max(0, top), rows - fits)
  }

  /** The cell under `point`, in cells from the screen's top-left, fractions included. */
  func cell(at point: CGPoint) -> (column: Float, row: Float) {
    let column = (point.x - inset.left) / metrics.width
    let row = (point.y - inset.top) / metrics.height + CGFloat(firstRow)
    return (Float(max(0, column)), Float(max(0, row)))
  }

  /** Shows `next`, redrawing only the rows it changes. */
  func show(_ next: TerminalScreen?) {
    let previous = screen
    screen = next
    backgroundColor = next.map { color($0.background) } ?? .clear
    guard let next else {
      rows.forEach { $0.removeFromSuperlayer() }
      rows = []
      return
    }
    let count = Int(next.rows)
    let reshaped =
      rows.count != count || previous?.columns != next.columns
      || previous?.background != next.background
    let top = firstRow(of: next)
    if rows.count != count {
      rows.forEach { $0.removeFromSuperlayer() }
      rows = (0..<count).map { RowLayer(canvas: self, index: $0) }
      rows.forEach { layer.addSublayer($0) }
      firstRow = top
      placeRows()
    } else if top != firstRow {
      firstRow = top
      placeRows()
    }
    // Rows the cursor leaves or comes to redraw with the rows whose cells changed.
    var cursorRows = Set<Int>()
    if previous?.cursor != next.cursor {
      if let row = previous?.cursor?.row { cursorRows.insert(Int(row)) }
      if let row = next.cursor?.row { cursorRows.insert(Int(row)) }
    }
    for (index, row) in rows.enumerated() {
      let line = next.lines[safe: index]
      if reshaped || cursorRows.contains(index) || previous?.lines[safe: index] != line {
        row.setNeedsDisplay()
      }
    }
  }

  private func relayout() {
    placeRows()
    rows.forEach { $0.setNeedsDisplay() }
    setNeedsLayout()
  }

  private func placeRows() {
    let scale = window?.screen.scale ?? traitCollection.displayScale
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for row in rows {
      row.contentsScale = scale
      row.frame = CGRect(
        x: 0, y: inset.top + CGFloat(row.index - firstRow) * metrics.height, width: bounds.width,
        height: metrics.height)
    }
    CATransaction.commit()
  }

  /** Draws row `index` of the screen into `context`, the row's own, from the row's top-left. */
  fileprivate func draw(row index: Int, in context: CGContext) {
    guard let screen, let line = screen.lines[safe: index] else { return }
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
    if let cursor = screen.cursor, Int(cursor.row) == index {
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

/** One row of the canvas, which draws itself when its cells change. */
private final class RowLayer: CALayer {
  weak var canvas: TerminalCanvas?
  let index: Int

  init(canvas: TerminalCanvas, index: Int) {
    self.canvas = canvas
    self.index = index
    super.init()
    isOpaque = false
    needsDisplayOnBoundsChange = true
  }

  override init(layer: Any) {
    let other = layer as? RowLayer
    canvas = other?.canvas
    index = other?.index ?? 0
    super.init(layer: layer)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  // A row changes in place: no fade.
  override func action(forKey event: String) -> (any CAAction)? { nil }

  override func draw(in context: CGContext) {
    canvas?.draw(row: index, in: context)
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

extension Array {
  fileprivate subscript(safe index: Int) -> Element? {
    indices.contains(index) ? self[index] : nil
  }
}
