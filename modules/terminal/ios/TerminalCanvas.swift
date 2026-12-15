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
  /** How far down the header reaches: the room between it and the first line is what bleeds. */
  var header: CGFloat = 0 {
    didSet { if header != oldValue { relayout() } }
  }
  /** Told when the grid that fits may have changed. */
  var onGrid: (() -> Void)?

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
  /**
   * The first line's backgrounds over the room between it and the header, when the line is a
   * program's full-width row and no line comes before it: edge to edge there as at the sides. It
   * stops at the header, which keeps the system's own surface.
   */
  private lazy var bleed: BleedLayer = {
    let layer = BleedLayer(canvas: self)
    layer.isHidden = true
    self.layer.insertSublayer(layer, at: 0)
    return layer
  }()
  /** What the bleed was drawn from. */
  private var bled: [CellSpan]?

  /** The backgrounds line `number` bleeds, if it is a full-width row. */
  private func bleeding(_ number: UInt64) -> [CellSpan]? {
    guard let line = screen?.line(number), line.edgeToEdge else { return nil }
    return line.backgrounds
  }

  private lazy var composingLayer: ComposingLayer = {
    let layer = ComposingLayer(canvas: self)
    layer.isHidden = true
    layer.zPosition = 1
    self.layer.addSublayer(layer)
    return layer
  }()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    clipsToBounds = true
    isUserInteractionEnabled = false
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /** The rows that fit between the insets at the font's own height. */
  private var lines: Int {
    // A hair over, so a row that fits exactly still counts despite rounding, as the scroll's does.
    Int((bounds.height - inset.top - inset.bottom) / metrics.height + 0.001)
  }

  /**
   * A row's height: the font's, whatever room the insets leave, so the lines keep their place as
   * the keyboard comes and goes. Room for less than a row stays under the grid.
   */
  var rowHeight: CGFloat { metrics.height }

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
    onGrid?()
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
      // Spare rows wait in the layer tree, hidden, so they leave it too.
      (Array(rows.values) + spare).forEach { $0.removeFromSuperlayer() }
      rows = [:]
      spare = []
      pictures = [:]
      imageLines = [:]
      blinkingLines = []
      composingLayer.isHidden = true
      bleed.isHidden = true
      bled = nil
      syncBlink()
      return
    }
    let redrawn =
      previous?.columns != next.columns || previous?.background != next.background
      || previous?.place.epoch != next.place.epoch
    if redrawn { bled = nil }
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
      if row.superlayer == nil { layer.addSublayer(row) }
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
    bled = nil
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
    // A row of another height, as for another font size, draws its backgrounds and text anew.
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
    if let screen {
      // The oldest line the view can show has none before it.
      let first = screen.place.oldest
      let room = inset.top + pixel(Double(first) * height - offset) - header
      let bleeding = room > 0 ? self.bleeding(first) : nil
      if let bleeding {
        bleed.contentsScale = scale
        bleed.line = first
        bleed.frame = CGRect(x: 0, y: header, width: bounds.width, height: room)
        if bleeding != bled { bleed.setNeedsDisplay() }
      }
      bleed.isHidden = bleeding == nil
      bled = bleeding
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
    let height = rowHeight
    let drawer = lineDrawer(height: height, scale: scale)
    let pixel = { (x: CGFloat) in (x * scale).rounded() / scale }
    let x = { (column: Int) in pixel(self.inset.left + CGFloat(column) * self.metrics.width) }
    let thickness = drawer.thickness
    context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
    for drawn in layout.cells {
      let top = CGFloat(drawn.row) * height
      let rect = CGRect(
        x: x(drawn.column), y: top, width: x(drawn.column + drawn.width) - x(drawn.column),
        height: height)
      context.setFillColor(cgColor(screen.background))
      context.fill(rect)
      drawer.drawText(
        drawn.text, at: rect.minX, perCell: false, color: foreground, font: metrics.regular,
        in: context, baseline: top + drawer.baseline)
      context.setFillColor(cgColor(foreground))
      context.fill(
        CGRect(
          x: rect.minX, y: top + min(drawer.baseline + thickness, height - thickness * 3),
          width: rect.width, height: thickness))
    }
    context.setFillColor(cgColor(cursor.color))
    context.fill(
      CGRect(
        x: x(layout.caret.column), y: CGFloat(layout.caret.row) * height, width: thickness,
        height: height))
  }

  /** Draws the canvas's lines `height` tall, `scale` pixels to a point. */
  private func lineDrawer(height: CGFloat, scale: CGFloat) -> LineDrawer {
    LineDrawer(
      metrics: metrics, left: inset.left, columns: screen?.columns ?? 0, right: bounds.width,
      height: height,
      baseline: metrics.baseline,
      scale: scale, blinkVisible: blinkVisible)
  }

  /** Draws line `number`'s backgrounds `height` tall, over the room above it. */
  fileprivate func drawBleed(
    line number: UInt64, height: CGFloat, scale: CGFloat, in context: CGContext
  ) {
    guard let line = screen?.line(number) else { return }
    lineDrawer(height: height, scale: scale).drawBackgrounds(line, in: context)
  }

  /**
   * Draws line `number`, `height` tall, into `context`, the line's own, from its top-left, which
   * lies on one of the screen's pixels, `scale` to a point.
   */
  fileprivate func draw(
    line number: UInt64, height: CGFloat, scale: CGFloat, in context: CGContext
  ) {
    guard let screen, let line = screen.line(number) else { return }
    let drawer = lineDrawer(height: height, scale: scale)
    let images = imageLines[number] ?? []
    drawer.draw(line, in: context, images: images.isEmpty ? nil : { layer in
      for image in images where image.layer == layer {
        self.draw(image, on: number, height: height, scale: scale, in: context)
      }
    })
    if let cursor = screen.cursor, cursor.line == number,
      !cursor.blinking || !cursorBlinks || blinkVisible
    {
      let rect = drawer.span(cursor.column, cursor.width)
      let thickness = drawer.thickness
      context.setFillColor(cgColor(cursor.color))
      switch cursor.shape {
      case .block:
        context.fill(rect)
        if !TerminalSymbols.draw(
          cursor.text, in: rect, scale: scale, color: cgColor(cursor.textColor), context: context)
        {
          drawer.drawText(
            cursor.text, at: rect.minX, perCell: false, color: cursor.textColor,
            font: metrics.font(bold: cursor.bold, italic: cursor.italic), in: context)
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
    // The Machine's cell pixels, scaled to the cell drawn.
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

/** The first line's backgrounds over the room above it. */
private final class BleedLayer: CALayer {
  weak var canvas: TerminalCanvas?
  var line: UInt64 = 0

  init(canvas: TerminalCanvas) {
    self.canvas = canvas
    super.init()
    isOpaque = false
    needsDisplayOnBoundsChange = true
  }

  override init(layer: Any) {
    let other = layer as? BleedLayer
    canvas = other?.canvas
    line = other?.line ?? 0
    super.init(layer: layer)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func action(forKey event: String) -> (any CAAction)? { nil }

  override func draw(in context: CGContext) {
    canvas?.drawBleed(line: line, height: bounds.height, scale: contentsScale, in: context)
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
