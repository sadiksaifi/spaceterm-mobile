import CoreText
import Libspaceterm
import UIKit

/**
 * Draws one of a terminal's lines into a context whose origin is the line's top-left, as both the
 * live terminal and a Pane's snapshot draw theirs: backgrounds, Find's matches, underlines with
 * the links' and overlines, text, then strikethroughs, each in its cells.
 */
struct LineDrawer {
  let metrics: CellMetrics
  /** Where the first column starts. */
  let left: CGFloat
  /**
   * The screen's columns. An edge-to-edge line's background out to the last one colors the margin
   * out to `right`.
   */
  let columns: UInt16
  /** The line's right edge: the view's side. */
  let right: CGFloat
  let height: CGFloat
  /** The text's baseline from the line's top. */
  let baseline: CGFloat
  /** The pixels to a point the line is drawn at, which the cells' edges fall on. */
  let scale: CGFloat
  /** Whether blinking text and lines show: in the first half of each blink, or when nothing blinks. */
  var blinkVisible = true

  /**
   * Draws `line`. `images` draws what goes under the backgrounds, under the text and over it, each
   * as its turn comes.
   */
  func draw(_ line: TerminalLine, in context: CGContext, images: ((ImageLayer) -> Void)? = nil) {
    images?(.belowBackground)
    drawBackgrounds(line, in: context)
    drawRest(line, in: context, images: images)
  }

  /**
   * The line's backgrounds, `height` tall. A program's full-width row colors the margins beside
   * it too, out to the screen's sides, so it looks edge to edge. Any other line keeps its margins.
   * The first line of all, when it is such a row, is drawn this way again over the room above it,
   * up to the header.
   */
  func drawBackgrounds(_ line: TerminalLine, in context: CGContext) {
    for background in line.backgrounds {
      var rect = span(background.start, background.len)
      if line.edgeToEdge, background.start == 0 {
        rect = rect.union(CGRect(x: 0, y: 0, width: 1, height: height))
      }
      if line.edgeToEdge, UInt32(background.start) + UInt32(background.len) >= UInt32(columns) {
        rect.size.width = max(rect.width, right - rect.minX)
      }
      context.setFillColor(cgColor(background.color))
      context.fill(rect)
    }
  }

  private func drawRest(_ line: TerminalLine, in context: CGContext, images: ((ImageLayer) -> Void)?) {
    // Find's matches stay in their cells.
    for found in line.found {
      context.setFillColor(cgColor(found.color))
      context.fill(span(found.start, found.len))
    }
    images?(.belowText)
    drawLines(line, over: false, in: context)
    // Core Text draws upward from the baseline; the layer's context runs downward.
    context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    for run in line.text where shows(run.blinking) {
      // Box drawing, blocks and Powerline separators fill their cells, so they join across rows.
      if !run.perCell,
        TerminalSymbols.draw(
          run.text, in: span(run.column, run.width), scale: scale, color: cgColor(run.color),
          context: context)
      {
        continue
      }
      drawText(
        run.text, at: x(run.column), perCell: run.perCell, color: run.color,
        font: metrics.font(bold: run.bold, italic: run.italic), in: context)
    }
    drawLines(line, over: true, in: context)
    images?(.aboveText)
  }

  /** The thickness of an underline or a strikethrough. */
  var thickness: CGFloat { max(1, (metrics.height / 16).rounded()) }

  /** Where column `column` starts. */
  func x(_ column: UInt16) -> CGFloat {
    left + CGFloat(column) * metrics.width
  }

  /**
   * `length` cells from column `start`, the line's height, on the screen's pixels, so cells side by
   * side meet with no seam, as their symbols do.
   */
  func span(_ start: UInt16, _ length: UInt16) -> CGRect {
    let left = pixel(x(start))
    return CGRect(x: left, y: 0, width: pixel(x(start + length)) - left, height: height)
  }

  private func pixel(_ x: CGFloat) -> CGFloat {
    (x * scale).rounded() / scale
  }

  /** Hidden in the blink's other half, as Desktop hides them. */
  private func shows(_ blinking: Bool) -> Bool {
    !blinking || blinkVisible
  }

  /** The line's underlines, its links' among them, and overlines, or with `over` its strikethroughs. */
  private func drawLines(_ line: TerminalLine, over: Bool, in context: CGContext) {
    let thickness = thickness
    // Low enough to clear the text, with room for a double or curly underline in the row.
    let underline = min(baseline + thickness, height - thickness * 3)
    let lines = over ? line.lines : line.lines + line.links
    for drawn in lines where (drawn.kind == .strikethrough) == over && shows(drawn.blinking) {
      let rect = span(drawn.start, drawn.len)
      context.setFillColor(cgColor(drawn.color))
      // Desktop's styles, in its proportions to the line's thickness.
      let fill = { (y: CGFloat, from: CGFloat, width: CGFloat) in
        let width = min(width, rect.maxX - from)
        context.fill(CGRect(x: from, y: y, width: width, height: thickness))
      }
      let pattern = { (on: CGFloat, off: CGFloat) in
        for x in stride(from: rect.minX, to: rect.maxX, by: on + off) {
          fill(underline, x, on)
        }
      }
      switch drawn.kind {
      case .underline: fill(underline, rect.minX, rect.width)
      case .doubleUnderline:
        fill(underline, rect.minX, rect.width)
        fill(underline + thickness * 2, rect.minX, rect.width)
      case .dottedUnderline: pattern(thickness, thickness)
      case .dashedUnderline: pattern(thickness * 3, thickness * 2)
      case .curlyUnderline:
        drawWave(
          in: rect, center: underline + thickness * 1.5, thickness: thickness,
          color: cgColor(drawn.color), context: context)
      case .overline: fill(0, rect.minX, rect.width)
      case .strikethrough: fill((baseline * 0.65).rounded(), rect.minX, rect.width)
      }
    }
  }

  /**
   * Draws a curly underline across `rect`, as Desktop's: a wave `thickness` thick around `center`,
   * rising and falling 0.8 of its thickness, one wave every nine thicknesses.
   */
  private func drawWave(
    in rect: CGRect, center: CGFloat, thickness: CGFloat, color: CGColor, context: CGContext
  ) {
    let amplitude = thickness * 0.8
    let wavelength = thickness * 9
    let step = 1 / scale
    let path = CGMutablePath()
    path.move(to: CGPoint(x: rect.minX, y: center))
    for x in stride(from: rect.minX + step, through: rect.maxX, by: step) {
      let phase = (x - rect.minX) / wavelength * 2 * .pi
      path.addLine(to: CGPoint(x: x, y: center - sin(phase) * amplitude))
    }
    context.saveGState()
    context.clip(to: CGRect(x: rect.minX, y: 0, width: rect.width, height: height))
    context.addPath(path)
    context.setStrokeColor(color)
    context.setLineWidth(thickness)
    context.strokePath()
    context.restoreGState()
  }

  /**
   * Draws `text` from `x`, on `baseline` or the line's. Per cell, each character takes the next
   * column, its glyph from `font` where it has one and from a font that has it otherwise. Else the
   * text is shaped as a whole.
   */
  func drawText(
    _ text: String, at x: CGFloat, perCell: Bool, color: UInt32, font: CTFont,
    in context: CGContext, baseline: CGFloat? = nil
  ) {
    guard !text.isEmpty else { return }
    let baseline = baseline ?? self.baseline
    let fill = cgColor(color)
    guard perCell else {
      return drawShaped(text, at: CGPoint(x: x, y: baseline), font: font, color: fill, in: context)
    }
    var glyphs: [CGGlyph] = []
    // In text space, which the flipped text matrix turns upside down.
    var positions: [CGPoint] = []
    glyphs.reserveCapacity(text.utf8.count)
    positions.reserveCapacity(text.utf8.count)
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

/** `0xRRGGBBAA` as a color. */
func cgColor(_ rgba: UInt32) -> CGColor {
  CGColor(
    srgbRed: CGFloat((rgba >> 24) & 0xff) / 255, green: CGFloat((rgba >> 16) & 0xff) / 255,
    blue: CGFloat((rgba >> 8) & 0xff) / 255, alpha: CGFloat(rgba & 0xff) / 255)
}
