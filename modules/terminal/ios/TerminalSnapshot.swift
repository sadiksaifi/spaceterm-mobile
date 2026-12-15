import ExpoModulesCore
import ExpoUI
import Libspaceterm
import SwiftUI
import UIKit

/** What JavaScript gives a snapshot: see `TerminalSnapshotProps` in `TerminalSnapshot.tsx`. */
final class TerminalSnapshotProps: UIBaseViewProps {
  @Field var rows: [[[String: Any]]] = []
  @Field var columns: Int = 0
  @Field var sourceColumns: Int = 0
  @Field var screenColors = SessionColors()
  @Field var colors = TerminalColors()
  @Field var fontSize: Double = 13
  @Field var scale: Double = 1
  @Field var inset = SnapshotInset()
}

/** The colors of a Pane's Terminal Session, as `LibspacetermModule` gives them to JavaScript. */
struct SessionColors: Record {
  @Field var reversed = false
  @Field var foreground = 0
  @Field var background = 0
  @Field var cursor = 0
  @Field var cursorText = 0
  @Field var palette: [Int] = []
  @Field var foregroundOverridden = false
  @Field var backgroundOverridden = false
  @Field var cursorOverridden = false
  @Field var paletteOverridden: [Int] = []

  var colors: ScreenColors {
    ScreenColors(
      reversed: reversed,
      foreground: UInt32(clamping: foreground), background: UInt32(clamping: background),
      cursor: UInt32(clamping: cursor), cursorText: UInt32(clamping: cursorText),
      palette: palette.map { UInt32(clamping: $0) }, foregroundOverridden: foregroundOverridden,
      backgroundOverridden: backgroundOverridden, cursorOverridden: cursorOverridden,
      paletteOverridden: paletteOverridden.map { UInt16(clamping: $0) })
  }
}

struct SnapshotInset: Record {
  @Field var top: Double = 0
  @Field var left: Double = 0
  /** How far above the first row a full-width first row colors: all of `top` unless given. */
  @Field var lead: Double? = nil
}

/** A Pane's last screen, drawn as the live terminal draws its lines. */
struct TerminalSnapshotView: ExpoSwiftUI.View {
  @ObservedObject var props: TerminalSnapshotProps

  init(props: TerminalSnapshotProps) {
    self.props = props
  }

  var body: some View {
    SnapshotRepresentable(
      snapshot: Snapshot(
        rows: props.rows.map { $0.map(screenRun) }, columns: UInt16(clamping: props.columns),
        sourceColumns: UInt16(clamping: props.sourceColumns), colors: props.screenColors.colors,
        style: props.colors.style, fontSize: CGFloat(props.fontSize),
        scale: CGFloat(max(props.scale, 0.01)),
        top: CGFloat(props.inset.top), left: CGFloat(props.inset.left),
        lead: props.inset.lead.map { CGFloat($0) })
    )
    // What VoiceOver reads of it, JavaScript says.
    .accessibilityElement(children: .ignore)
  }
}

/** Everything a snapshot is drawn from, so it is drawn again only when one of them changes. */
struct Snapshot: Equatable {
  var rows: [[ScreenRun]] = []
  /** The columns sent, of the Pane's `sourceColumns`. */
  var columns: UInt16 = 0
  var sourceColumns: UInt16 = 0
  /** The Session's colors, which show where its program chose them. */
  var colors = ScreenColors(
    reversed: false, foreground: 0, background: 0, cursor: 0, cursorText: 0, palette: [],
    foregroundOverridden: false, backgroundOverridden: false, cursorOverridden: false,
    paletteOverridden: [])
  var style = TerminalStyle(
    foreground: 0, background: 0, cursor: 0, palette: [], dim: [], dimForeground: 0,
    brightForeground: 0)
  /** The live terminal's font size, in the page's points. */
  var fontSize: CGFloat = 13
  /** How many of the page's points one of the view's is. */
  var scale: CGFloat = 1
  /** Where the first row and column start, in the view's points. */
  var top: CGFloat = 0
  var left: CGFloat = 0
  /** How far above the first row a full-width first row colors, in the view's points. */
  var lead: CGFloat?
}

private struct SnapshotRepresentable: UIViewRepresentable {
  let snapshot: Snapshot

  func makeUIView(context: Context) -> SnapshotCanvas {
    SnapshotCanvas()
  }

  func updateUIView(_ view: SnapshotCanvas, context: Context) {
    view.snapshot = snapshot
  }
}

/**
 * Draws a snapshot's lines as the live terminal on the page draws them, `scale` times smaller: its
 * font and rows, its colors and shapes. Drawn once for each change, into a
 * layer as tall as the lines, cut at the view's edges.
 */
final class SnapshotCanvas: UIView {
  var snapshot = Snapshot() {
    didSet {
      guard snapshot != oldValue else { return }
      if snapshot.rows != oldValue.rows || snapshot.sourceColumns != oldValue.sourceColumns
        || snapshot.colors != oldValue.colors || snapshot.style != oldValue.style
      {
        // A screen with no rows, as one a program cleared, still has its background.
        drawn = drawScreen(
          rows: snapshot.rows, sourceColumns: snapshot.sourceColumns, colors: snapshot.colors,
          style: snapshot.style)
        // As the live terminal fills its own: the Session's background where its program chose one.
        backgroundColor = drawn.map { UIColor(cgColor: cgColor($0.background)) } ?? .clear
      }
      setNeedsLayout()
      lines.setNeedsDisplay()
    }
  }
  private var drawn: DrawnScreen?
  private let lines = LinesLayer()

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    backgroundColor = .clear
    clipsToBounds = true
    isUserInteractionEnabled = false
    isAccessibilityElement = false
    lines.canvas = self
    layer.addSublayer(lines)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /** The page's grid: its metrics, its row height and the text's baseline in a row. */
  private var grid: (metrics: CellMetrics, rowHeight: CGFloat, baseline: CGFloat) {
    let metrics = CellMetrics.shared(size: snapshot.fontSize)
    // As the live terminal's rows: see `TerminalCanvas.rowHeight`.
    return (metrics, metrics.height, metrics.baseline)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let scale = window?.screen.scale ?? traitCollection.displayScale
    // The lines start on one of the screen's pixels wherever the view does, as the live
    // terminal's do, so its lines and edges stay as sharp: a page's snapshot starts a fraction of
    // a pixel above and left of its text.
    let origin = window.map { convert(CGPoint.zero, to: $0) } ?? .zero
    let aligned = { (point: CGFloat) in (point * scale).rounded(.down) / scale - point }
    shift = CGPoint(x: -aligned(origin.x), y: -aligned(origin.y))
    let rows = CGFloat(drawn?.lines.count ?? 0)
    let height = rows == 0 ? 0 : shift.y + snapshot.top + rows * grid.rowHeight / snapshot.scale
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    lines.contentsScale = scale
    lines.frame = CGRect(
      x: -shift.x, y: -shift.y, width: bounds.width + shift.x,
      height: min(bounds.height + shift.y, ceil(height * scale) / scale))
    CATransaction.commit()
  }

  /** How far the lines' layer starts above and left of the view, under a pixel. */
  private var shift = CGPoint.zero {
    didSet { if shift != oldValue { lines.setNeedsDisplay() } }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    setNeedsLayout()
  }

  /** Draws the lines into `context`, the lines' layer's, `pixels` to a point. */
  fileprivate func draw(in context: CGContext, pixels: CGFloat) {
    guard let drawn, !drawn.lines.isEmpty else { return }
    let (metrics, rowHeight, baseline) = grid
    let scale = snapshot.scale
    // In the page's points from here, on the screen's pixels as they fall on the page.
    let pagePixels = pixels / scale
    let pixel = { (y: CGFloat) in (y * pagePixels).rounded() / pagePixels }
    context.scaleBy(x: 1 / scale, y: 1 / scale)
    // Each row from the first's pixel, as the live terminal places its rows from its grid's top.
    let top = pixel((shift.y + snapshot.top) * scale)
    let bottom = context.boundingBoxOfClipPath.maxY
    // As the live terminal: a full-width first row colors the room above it too.
    let from = snapshot.lead.map { max(0, top - pixel($0 * scale)) } ?? 0
    if let first = drawn.lines.first, first.edgeToEdge, top > from {
      context.saveGState()
      context.translateBy(x: 0, y: from)
      LineDrawer(
        metrics: metrics, left: (shift.x + snapshot.left) * scale, columns: snapshot.columns,
        right: (shift.x + bounds.width) * scale, height: top - from, baseline: baseline,
        scale: pagePixels
      ).drawBackgrounds(first, in: context)
      context.restoreGState()
    }
    for (row, line) in drawn.lines.enumerated() {
      let y = top + pixel(CGFloat(row) * rowHeight)
      guard y < bottom else { break }
      let drawer = LineDrawer(
        metrics: metrics, left: (shift.x + snapshot.left) * scale, columns: snapshot.columns,
        right: (shift.x + bounds.width) * scale,
        height: top + pixel(CGFloat(row + 1) * rowHeight) - y, baseline: baseline,
        scale: pagePixels)
      context.saveGState()
      context.translateBy(x: 0, y: y)
      drawer.draw(line, in: context)
      context.restoreGState()
    }
  }
}

/** The snapshot's lines, drawn by its canvas. */
private final class LinesLayer: CALayer {
  weak var canvas: SnapshotCanvas?

  override init() {
    super.init()
    isOpaque = false
    needsDisplayOnBoundsChange = true
  }

  override init(layer: Any) {
    canvas = (layer as? LinesLayer)?.canvas
    super.init(layer: layer)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override func action(forKey event: String) -> (any CAAction)? { nil }

  override func draw(in context: CGContext) {
    canvas?.draw(in: context, pixels: contentsScale)
  }
}

extension CellMetrics {
  private static var made: [CGFloat: CellMetrics] = [:]

  /** The metrics at `size`, made once for every snapshot that draws at it. */
  static func shared(size: CGFloat) -> CellMetrics {
    if let metrics = made[size] { return metrics }
    let metrics = CellMetrics(size: size)
    made[size] = metrics
    return metrics
  }
}

/** A run as `LibspacetermModule` gives it to JavaScript. */
private func screenRun(_ run: [String: Any]) -> ScreenRun {
  let flag = { (key: String) in run[key] as? Bool ?? false }
  return ScreenRun(
    text: run["text"] as? String ?? "",
    cells: (run["cells"] as? [Any])?.compactMap { ($0 as? NSNumber)?.uint16Value } ?? [],
    foreground: runColor(run["foreground"]), background: runColor(run["background"]),
    inverse: flag("inverse"), bold: flag("bold"), faint: flag("faint"), italic: flag("italic"),
    underline: (run["underline"] as? String).flatMap(runUnderline),
    underlineColor: runColor(run["underlineColor"]), overline: flag("overline"),
    strikethrough: flag("strikethrough"))
}

/** `#rrggbb` as a string, a palette entry as its index, the terminal's own color as null. */
private func runColor(_ value: Any?) -> RunColor? {
  if let hex = value as? String { return .rgb(hex: hex) }
  if let index = value as? NSNumber { return .palette(index: index.uint8Value) }
  return nil
}

private func runUnderline(_ name: String) -> RunUnderline? {
  switch name {
  case "single": .single
  case "double": .double
  case "curly": .curly
  case "dotted": .dotted
  case "dashed": .dashed
  default: nil
  }
}
