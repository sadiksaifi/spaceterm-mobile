import CoreText
import KeyRow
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
    // The app's own faces, the ones SpaceTerm Desktop draws its terminal in: see app.config.ts.
    // Core Text substitutes a font for a name it does not have, and that one may not be monospaced.
    let face = { (name: String, weight: UIFont.Weight, italic: Bool) -> CTFont in
      let font = CTFontCreateWithName("SpaceTermDefault-\(name)" as CFString, size, nil)
      if CTFontCopyPostScriptName(font) as String == "SpaceTermDefault-\(name)" { return font }
      let system: CTFont = UIFont.monospacedSystemFont(ofSize: size, weight: weight)
      guard italic else { return system }
      return CTFontCreateCopyWithSymbolicTraits(system, size, nil, .traitItalic, .traitItalic)
        ?? system
    }
    regular = face("Regular", .regular, false)
    bold = face("Bold", .bold, false)
    italic = face("Italic", .regular, true)
    boldItalic = face("BoldItalic", .bold, true)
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
   * Where the lines show whole from, the grid's top: they fade out above it, over `fadeHeight`,
   * into the header. The system's scroll edge effect would reach past it, over the first line.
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
  /** The row height the lines were drawn at. */
  private var drawnHeight: CGFloat = 0

  /** The pixels of an image a screen places, by the number its `TerminalImage` gives it. */
  var pixels: ((UInt64) -> TerminalPicture?)?
  /** The images the screen places, each made once from its pixels while the screen shows it. */
  private var pictures: [UInt64: CGImage] = [:]
  /** The images on each line the screen carries, in the order they draw. */
  private var imageLines: [UInt64: [TerminalImage]] = [:]

  /**
   * Whether anything may blink: the terminal shows with the app in front, and Reduce Motion is
   * off. Otherwise blinking text and the cursor show steadily.
   */
  var blinks = false {
    didSet { if blinks != oldValue { syncBlink() } }
  }
  /**
   * Whether a cursor the program asks to blink does: while the terminal takes typing, as on
   * Desktop while it has focus. A change starts the blink from its visible half.
   */
  var cursorBlinks = false {
    didSet {
      guard cursorBlinks != oldValue else { return }
      resetBlink()
      if let line = screen?.cursor?.line { rows[line]?.setNeedsDisplay() }
      syncBlink()
    }
  }
  /** Whether blinking text and the blinking cursor show now: in the first half of each blink. */
  private var blinkVisible = true
  private var blinkTimer: Timer?
  /** The lines drawn with blinking text, which redraw as the blink turns. */
  private var blinkingLines = Set<UInt64>()
  /** Each half of a blink, as on Desktop. */
  private static let blinkInterval: TimeInterval = 0.6

  /**
   * What an input method is composing, drawn over the lines from the cursor's cell as Desktop
   * draws it: underlined on the background, wrapping at the grid's edge, with a thin caret.
   */
  var composing: Composing? {
    didSet {
      guard composing != oldValue else { return }
      composingLayer.isHidden = composing == nil
      composingLayer.setNeedsDisplay()
      placeRows()
    }
  }
  /** The theme's text color, `0xRRGGBBAA`, which composed text takes. */
  var foreground: UInt32 = 0xffff_ffff {
    didSet { if foreground != oldValue { composingLayer.setNeedsDisplay() } }
  }
  private lazy var composingLayer: ComposingLayer = {
    let layer = ComposingLayer(canvas: self)
    layer.isHidden = true
    layer.zPosition = 1
    fading.addSublayer(layer)
    return layer
  }()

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

  /** The rows that fit between the insets at the font's own height. */
  private var lines: Int {
    Int((bounds.height - inset.top - inset.bottom) / metrics.height)
  }

  /**
   * A row's height: the font's, stretched by the fraction of a row the whole rows would leave, so
   * the rows fill the room between the insets exactly and the grid ends where they do.
   */
  var rowHeight: CGFloat {
    let height = bounds.height - inset.top - inset.bottom
    return lines >= 1 ? max(metrics.height, height / CGFloat(lines)) : metrics.height
  }

  /** The grid that fits, or `nil` without room for a terminal. */
  var grid: TerminalSize? {
    let width = bounds.width - inset.left - inset.right
    let columns = Int(width / metrics.width)
    let lines = lines
    guard columns >= 2, lines >= 2 else { return nil }
    let scale = window?.screen.scale ?? traitCollection.displayScale
    return TerminalSize(
      columns: UInt16(min(columns, Int(UInt16.max))), rows: UInt16(min(lines, Int(UInt16.max))),
      cellWidth: UInt16((metrics.width * scale).rounded()),
      cellHeight: UInt16((rowHeight * scale).rounded()))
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
    let row = Double((point.y - inset.top) / rowHeight) + top - screenTop
    return (Float(max(0, column)), Float(max(0, row)))
  }

  /** Line `line` where it is now, across the grid's width. */
  func lineRect(_ line: UInt64) -> CGRect {
    CGRect(
      x: inset.left, y: inset.top + CGFloat(Double(line) - top) * rowHeight,
      width: bounds.width - inset.left - inset.right, height: rowHeight)
  }

  /** The lines that show between the insets now, in part or whole. */
  var shownLines: ClosedRange<UInt64>? {
    let rows = (bounds.height - inset.top - inset.bottom) / rowHeight
    guard rows > 0 else { return nil }
    let first = max(0, top.rounded(.down))
    let last = max(first, (top + Double(rows)).rounded(.up) - 1)
    return UInt64(first)...UInt64(last)
  }

  /** The cursor's cell where the lines are now, or `nil` without a cursor. */
  func cursorRect() -> CGRect? {
    guard let cursor = screen?.cursor else { return nil }
    let y = inset.top + CGFloat(Double(cursor.line) - top) * rowHeight
    return CGRect(
      x: inset.left + CGFloat(cursor.column) * metrics.width, y: y,
      width: CGFloat(max(1, cursor.width)) * metrics.width, height: rowHeight)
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
      pictures = [:]
      imageLines = [:]
      blinkingLines = []
      composingLayer.isHidden = true
      syncBlink()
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
    // Lines whose images change redraw too, once each image's pixels are in hand.
    let placed = Self.imageLines(next.images, within: lines)
    let imagesChanged = Set(placed.keys).union(imageLines.keys).filter {
      placed[$0] != imageLines[$0]
    }
    imageLines = placed
    syncPictures(next.images)
    let scale = window?.screen.scale ?? traitCollection.displayScale
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for line in lines {
      if let row = rows[line] {
        if redrawn || cursorLines.contains(line) || imagesChanged.contains(line)
          || previous?.line(line) != next.line(line)
        {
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
    blinkingLines = Set(
      zip(lines, next.lines).compactMap { line, row in
        row.text.contains { $0.blinking } || row.lines.contains { $0.blinking } ? line : nil
      })
    syncBlink()
    // Composed text starts at the cursor, on the background.
    if composing != nil, previous?.cursor != next.cursor || previous?.background != next.background
      || previous?.columns != next.columns
    {
      composingLayer.setNeedsDisplay()
    }
    placeRows()
  }

  /** The images on each of `lines` they reach, in the order they draw. */
  private static func imageLines(_ images: [TerminalImage], within lines: Range<UInt64>)
    -> [UInt64: [TerminalImage]]
  {
    var placed: [UInt64: [TerminalImage]] = [:]
    for image in images {
      let cell = UInt64(max(1, image.cellHeight))
      let first = image.line + Int64(UInt64(image.offsetY) / cell)
      let end = image.line + Int64((UInt64(image.offsetY) + UInt64(image.height) + cell - 1) / cell)
      let from = max(first, Int64(lines.lowerBound))
      let to = min(end, Int64(clamping: lines.upperBound))
      guard from < to else { continue }
      for line in from..<to { placed[UInt64(line), default: []].append(image) }
    }
    return placed
  }

  /** Makes each image the screen places from its pixels, and lets go of those it no longer does. */
  private func syncPictures(_ images: [TerminalImage]) {
    let shown = Set(images.map(\.image))
    pictures = pictures.filter { shown.contains($0.key) }
    for number in shown where pictures[number] == nil {
      guard let pixels = pixels?(number), let picture = Self.picture(pixels) else { continue }
      pictures[number] = picture
    }
  }

  /**
   * `pixels` as an image in sRGB. It reads the terminal's pixels where they are, already
   * premultiplied, and keeps them while it lives, so making it copies and converts nothing.
   */
  private static func picture(_ pixels: TerminalPicture) -> CGImage? {
    let width = Int(pixels.width())
    let height = Int(pixels.height())
    guard width > 0, height > 0, let data = UnsafeRawPointer(bitPattern: UInt(pixels.address())),
      let space = CGColorSpace(name: CGColorSpace.sRGB)
    else { return nil }
    let owner = Unmanaged.passRetained(pixels)
    guard
      let provider = CGDataProvider(
        dataInfo: owner.toOpaque(), data: data, size: width * height * 4,
        releaseData: { owner, _, _ in
          guard let owner else { return }
          Unmanaged<TerminalPicture>.fromOpaque(owner).release()
        })
    else {
      owner.release()
      return nil
    }
    return CGImage(
      width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
      space: space,
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
      provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
  }

  /** Starts the blink again from its visible half, as typing does while the cursor blinks. */
  func restartBlink() {
    guard blinkTimer != nil, cursorBlinks, screen?.cursor?.blinking == true else { return }
    resetBlink()
    startBlink()
  }

  /** Blinks while something on screen blinks and may, and stops otherwise, showing it. */
  private func syncBlink() {
    let cursor = cursorBlinks && screen?.cursor?.blinking == true
    let blinking = blinks && (cursor || !blinkingLines.isEmpty)
    guard blinking != (blinkTimer != nil) else { return }
    resetBlink()
    if blinking { startBlink() }
  }

  private func resetBlink() {
    blinkTimer?.invalidate()
    blinkTimer = nil
    guard !blinkVisible else { return }
    blinkVisible = true
    redrawBlinking()
  }

  private func startBlink() {
    let timer = Timer(timeInterval: Self.blinkInterval, repeats: true) { [weak self] _ in
      guard let self else { return }
      self.blinkVisible.toggle()
      self.redrawBlinking()
    }
    RunLoop.main.add(timer, forMode: .common)
    blinkTimer = timer
  }

  /** Redraws only what blinks: the lines with blinking text and the blinking cursor's line. */
  private func redrawBlinking() {
    var lines = blinkingLines
    if cursorBlinks, let cursor = screen?.cursor, cursor.blinking { lines.insert(cursor.line) }
    for line in lines { rows[line]?.setNeedsDisplay() }
  }

  private func relayout() {
    placeRows()
    rows.values.forEach { $0.setNeedsDisplay() }
    composingLayer.setNeedsDisplay()
    setNeedsLayout()
  }

  /**
   * Places each line from the view's top. The offset from it is rounded to the screen's pixels,
   * as a scroll view's is, so text stays sharp while it moves.
   */
  private func placeRows() {
    let scale = window?.screen.scale ?? traitCollection.displayScale
    let rowHeight = rowHeight
    // A stretched row draws its backgrounds and text anew.
    if rowHeight != drawnHeight {
      drawnHeight = rowHeight
      rows.values.forEach { $0.setNeedsDisplay() }
    }
    let height = Double(rowHeight)
    let pixel = { (y: Double) in CGFloat((y * Double(scale)).rounded() / Double(scale)) }
    let offset = Double(pixel(top * height))
    // Each row starts on a pixel and reaches the next row's, so no seam shows between them.
    let reach = ceil(rowHeight * scale) / scale
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for (line, row) in rows {
      row.contentsScale = scale
      row.frame = CGRect(
        x: 0, y: inset.top + pixel(Double(line) * height - offset), width: bounds.width,
        height: reach)
    }
    if let composing, let cursor = screen?.cursor {
      let lines = composedLayout(composing, from: cursor).lines
      composingLayer.contentsScale = scale
      composingLayer.frame = CGRect(
        x: 0, y: inset.top + pixel(Double(cursor.line) * height - offset), width: bounds.width,
        height: CGFloat(lines) * rowHeight)
      composingLayer.isHidden = false
    } else {
      composingLayer.isHidden = true
    }
    CATransaction.commit()
  }

  /**
   * Where each character of `composing` goes, from the cursor's cell: its row from the cursor's
   * and its column, wrapping at the grid's edge as Desktop's do, with the caret's cell and the
   * rows it takes.
   */
  private func composedLayout(_ composing: Composing, from cursor: TerminalCursor) -> (
    cells: [(text: String, row: Int, column: Int, width: Int)], caret: (row: Int, column: Int),
    lines: Int
  ) {
    let columns = max(1, Int(screen?.columns ?? 1))
    var row = 0
    var column = min(Int(cursor.column), columns - 1)
    var offset = 0
    var caret: (row: Int, column: Int)? = composing.caret == 0 ? (row, column) : nil
    var cells: [(String, Int, Int, Int)] = []
    for character in composing.text {
      let width = min(columns, Self.columns(of: character))
      if column + width > columns {
        row += 1
        column = 0
      }
      if caret == nil, composing.caret <= offset { caret = (row, column) }
      cells.append((String(character), row, column, width))
      column += width
      offset += character.utf16.count
      if caret == nil, composing.caret <= offset { caret = (row, column) }
    }
    let end = caret ?? (row, column)
    return (cells, end, max(row, end.row) + 1)
  }

  /** The cells a character takes: two for East Asian wide characters and emoji, as a terminal
   * gives them, otherwise one. */
  private static func columns(of character: Character) -> Int {
    guard let scalar = character.unicodeScalars.first else { return 1 }
    let emoji = character.unicodeScalars.contains { $0.value == 0xfe0f }
    if scalar.properties.isEmojiPresentation || emoji { return 2 }
    switch scalar.value {
    case 0x1100...0x115f, 0x2e80...0x303e, 0x3041...0x33ff, 0x3400...0x4dbf, 0x4e00...0x9fff,
      0xa000...0xa4cf, 0xac00...0xd7a3, 0xf900...0xfaff, 0xfe30...0xfe4f, 0xff00...0xff60,
      0xffe0...0xffe6, 0x20000...0x3fffd:
      return 2
    default: return 1
    }
  }

  /** Draws what is being composed into its layer's `context`, from the cursor's row. */
  fileprivate func drawComposing(scale: CGFloat, in context: CGContext) {
    guard let composing, let screen, let cursor = screen.cursor else { return }
    let layout = composedLayout(composing, from: cursor)
    let cell = metrics
    let height = rowHeight
    let pixel = { (x: CGFloat) in (x * scale).rounded() / scale }
    let x = { (column: Int) in pixel(self.inset.left + CGFloat(column) * cell.width) }
    let thickness = max(1, (cell.height / 16).rounded())
    let baseline = self.baseline
    context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    for drawn in layout.cells {
      let top = CGFloat(drawn.row) * height
      let rect = CGRect(
        x: x(drawn.column), y: top, width: x(drawn.column + drawn.width) - x(drawn.column),
        height: height)
      context.setFillColor(cgColor(screen.background))
      context.fill(rect)
      draw(
        drawn.text, at: rect.minX, perCell: false, color: foreground, font: cell.regular,
        in: context, baseline: top + baseline)
      context.setFillColor(cgColor(foreground))
      context.fill(
        CGRect(
          x: rect.minX, y: top + min(baseline + thickness, height - thickness * 3),
          width: rect.width, height: thickness))
    }
    context.setFillColor(cgColor(cursor.color))
    context.fill(
      CGRect(
        x: x(layout.caret.column), y: CGFloat(layout.caret.row) * height, width: thickness,
        height: height))
  }

  /** The text's baseline in a row: the font's, centered in the stretched row on whole points. */
  private var baseline: CGFloat {
    metrics.baseline + ((rowHeight - metrics.height) / 2).rounded(.down)
  }

  /**
   * Draws line `number`, `height` tall, into `context`, the line's own, from its top-left, which
   * lies on one of the screen's pixels, `scale` to a point.
   */
  fileprivate func draw(
    line number: UInt64, height: CGFloat, scale: CGFloat, in context: CGContext
  ) {
    guard let screen, let line = screen.line(number) else { return }
    let cell = metrics
    // To the layer's edge, so stretched rows' backgrounds meet.
    let x = { (column: UInt16) in self.inset.left + CGFloat(column) * cell.width }
    // On the screen's pixels, so cells side by side meet with no seam, as their symbols do.
    let pixel = { (x: CGFloat) in (x * scale).rounded() / scale }
    let span = { (start: UInt16, length: UInt16) in
      let left = pixel(x(start))
      return CGRect(x: left, y: 0, width: pixel(x(start + length)) - left, height: height)
    }
    let images = imageLines[number] ?? []
    let drawImages = { (layer: ImageLayer) in
      for image in images where image.layer == layer {
        self.draw(image, on: number, height: height, scale: scale, in: context)
      }
    }
    drawImages(.belowBackground)
    // A colored cell at either edge of the line colors the margin beside it too, out to the screen's
    // side, as Ghostty's extended padding does: a program's full-width rows look edge to edge, and
    // lines on the default background keep their margins.
    for background in line.backgrounds {
      var rect = span(background.start, background.len)
      if background.start == 0 { rect = rect.union(CGRect(x: 0, y: 0, width: 1, height: height)) }
      if UInt32(background.start) + UInt32(background.len) >= UInt32(screen.columns) {
        rect.size.width = max(rect.width, bounds.width - rect.minX)
      }
      context.setFillColor(cgColor(background.color))
      context.fill(rect)
    }
    // Find's matches stay in their cells.
    for found in line.found {
      context.setFillColor(cgColor(found.color))
      context.fill(span(found.start, found.len))
    }
    drawImages(.belowText)
    let thickness = max(1, (cell.height / 16).rounded())
    let baseline = self.baseline
    // Hidden in the blink's other half, as Desktop hides them.
    let shows = { (blinking: Bool) in !blinking || self.blinkVisible }
    // Low enough to clear the text, with room for a double or curly underline in the row.
    let underline = min(baseline + thickness, height - thickness * 3)
    let drawLines = { (over: Bool) in
      for drawn in line.lines
      where (drawn.kind == .strikethrough) == over && shows(drawn.blinking) {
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
          self.drawWave(
            in: rect, center: underline + thickness * 1.5, thickness: thickness, scale: scale,
            color: cgColor(drawn.color), context: context)
        case .overline: fill(0, rect.minX, rect.width)
        case .strikethrough: fill((baseline * 0.65).rounded(), rect.minX, rect.width)
        }
      }
    }
    drawLines(false)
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
      draw(
        run.text, at: x(run.column), perCell: run.perCell, color: run.color,
        font: cell.font(bold: run.bold, italic: run.italic), in: context)
    }
    drawLines(true)
    drawImages(.aboveText)
    if let cursor = screen.cursor, cursor.line == number,
      !cursor.blinking || !cursorBlinks || blinkVisible
    {
      let rect = span(cursor.column, cursor.width)
      context.setFillColor(cgColor(cursor.color))
      switch cursor.shape {
      case .block:
        context.fill(rect)
        if !TerminalSymbols.draw(
          cursor.text, in: rect, scale: scale, color: cgColor(cursor.textColor), context: context)
        {
          draw(
            cursor.text, at: rect.minX, perCell: false, color: cursor.textColor,
            font: cell.font(bold: cursor.bold, italic: cursor.italic), in: context)
        }
      case .bar:
        context.fill(CGRect(x: rect.minX, y: 0, width: thickness * 2, height: height))
      case .underline:
        context.fill(
          CGRect(x: rect.minX, y: height - thickness * 2, width: rect.width, height: thickness * 2))
      case .hollowBlock:
        context.setStrokeColor(cgColor(cursor.color))
        context.setLineWidth(thickness)
        context.stroke(rect.insetBy(dx: thickness / 2, dy: thickness / 2))
      }
    }
  }

  /**
   * Draws the part of `image` that falls on line `number`, into the line's `context`, `height`
   * tall. It lies where it does on the canvas whichever line draws it, so its parts meet across
   * lines; the grid's sides cut it, as Desktop's do.
   */
  private func draw(
    _ image: TerminalImage, on number: UInt64, height: CGFloat, scale: CGFloat,
    in context: CGContext
  ) {
    guard let picture = pictures[image.image],
      let source = picture.cropping(
        to: CGRect(
          x: Int(image.sourceX), y: Int(image.sourceY), width: Int(image.sourceWidth),
          height: Int(image.sourceHeight)))
    else { return }
    let screenColumns = CGFloat(screen?.columns ?? 0)
    // The Machine's cell pixels, scaled to the cell drawn, stretched rows included.
    let row = Double(rowHeight)
    let across = metrics.width / CGFloat(max(1, image.cellWidth))
    let down = rowHeight / CGFloat(max(1, image.cellHeight))
    // A line's layer starts on the pixel its line does, and its part of the image ends where the
    // next line's starts, so no pixel is drawn twice.
    let pixelTop = { (line: Double) in (line * row * Double(scale)).rounded() / Double(scale) }
    let lineTop = pixelTop(Double(number))
    let lineHeight = CGFloat(pixelTop(Double(number) + 1) - lineTop)
    // On whole pixels, as the cells' backgrounds are, so its edges stay sharp.
    let pixel = { (x: CGFloat) in (x * scale).rounded() / scale }
    let left = pixel(
      inset.left + CGFloat(image.column) * metrics.width + CGFloat(image.offsetX) * across)
    let top = pixel(CGFloat(Double(image.line) * row - lineTop) + CGFloat(image.offsetY) * down)
    let rect = CGRect(
      x: left, y: top, width: pixel(left + CGFloat(image.width) * across) - left,
      height: pixel(top + CGFloat(image.height) * down) - top)
    let grid = CGRect(
      x: inset.left, y: 0, width: screenColumns * metrics.width, height: min(height, lineHeight))
    context.saveGState()
    context.clip(to: grid)
    // Images draw upward; the line's context runs downward.
    context.translateBy(x: 0, y: rect.minY + rect.maxY)
    context.scaleBy(x: 1, y: -1)
    context.interpolationQuality = .high
    context.draw(source, in: rect)
    context.restoreGState()
  }

  /**
   * Draws a curly underline across `rect`, as Desktop's: a wave `thickness` thick around `center`,
   * rising and falling 0.8 of its thickness, one wave every nine thicknesses.
   */
  private func drawWave(
    in rect: CGRect, center: CGFloat, thickness: CGFloat, scale: CGFloat, color: CGColor,
    context: CGContext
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
    context.clip(to: CGRect(x: rect.minX, y: 0, width: rect.width, height: bounds.height))
    context.addPath(path)
    context.setStrokeColor(color)
    context.setLineWidth(thickness)
    context.strokePath()
    context.restoreGState()
  }

  /**
   * Draws `text` from `x`. Per cell, each character takes the next column, its glyph from `font`
   * where it has one and from a font that has it otherwise. Else the text is shaped as a whole.
   */
  private func draw(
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
    canvas?.draw(line: line, height: bounds.height, scale: contentsScale, in: context)
  }
}

/** What an input method is composing, over the lines. */
private final class ComposingLayer: CALayer {
  weak var canvas: TerminalCanvas?

  init(canvas: TerminalCanvas) {
    self.canvas = canvas
    super.init()
    isOpaque = false
    needsDisplayOnBoundsChange = true
  }

  override init(layer: Any) {
    canvas = (layer as? ComposingLayer)?.canvas
    super.init(layer: layer)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func action(forKey event: String) -> (any CAAction)? { nil }

  override func draw(in context: CGContext) {
    canvas?.drawComposing(scale: contentsScale, in: context)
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
