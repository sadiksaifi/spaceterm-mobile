import Libspaceterm
import UIKit

/**
 * Selects the terminal's text as iOS selects text, with Desktop's words and lines. A touch and
 * hold selects the word under it and a drag from there extends the Selection; a double tap selects
 * a word and a triple tap the logical line, wrapped rows included. The Selection's handles drag
 * its ends, and a drag near the top or bottom scrolls on. The system's magnifier follows the
 * finger, and the edit menu offers Copy once the finger lifts. A tap away clears the Selection.
 */
final class TextSelection: NSObject, UIGestureRecognizerDelegate, UIEditMenuInteractionDelegate {
  let text = TerminalText()
  /** The word, or with 3 clicks the line, at a cell, by Desktop's rules. */
  var select: ((UInt64, UInt16, UInt8) -> TerminalSelection?)?
  /** Scrolls the lines by points, positive toward newer lines. */
  var onAutoscroll: ((CGFloat) -> Void)?
  /** The area the lines show in, in the host's coordinates, where a drag scrolls near its edges. */
  var visible: () -> CGRect = { .zero }
  /** The epoch the Selection's lines count in. */
  private var epoch: UInt64?

  /** Takes a handle's drag before a swipe scrolls. */
  private(set) lazy var handlePan: UIPanGestureRecognizer = {
    let pan = UIPanGestureRecognizer(target: self, action: #selector(handleDragged(_:)))
    pan.maximumNumberOfTouches = 1
    pan.delegate = self
    return pan
  }()
  private lazy var hold: UILongPressGestureRecognizer = {
    let hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
    hold.delegate = self
    return hold
  }()
  /** Selects a word. A tap that would raise the keyboard waits for it, so the lines stay put. */
  private(set) lazy var doubleTap = tap(2, #selector(doubleTapped(_:)))
  private lazy var tripleTap = tap(3, #selector(tripleTapped(_:)))
  /** Clears the Selection, once no double or triple tap is on its way. */
  private lazy var clearTap: UITapGestureRecognizer = {
    let tap = tap(1, #selector(cleared))
    tap.require(toFail: doubleTap)
    tap.require(toFail: tripleTap)
    return tap
  }()
  private lazy var menu = UIEditMenuInteraction(delegate: self)
  private weak var host: UIView?
  private var loupe: UITextLoupeSession?
  /** The Selection a drag started from, which it extends, and the end a handle drag moves. */
  private var anchor: TerminalRange?
  private var dragging: End?
  /** Where the finger is from the end it drags, so the end does not jump to the finger. */
  private var grip = CGPoint.zero
  private var autoscroll: CADisplayLink?
  private var lastPoint = CGPoint.zero

  private enum End { case start, end }

  /** Whether there is a Selection. */
  var active: Bool { text.selection != nil }

  /** Takes touches on `host`, the terminal's view. */
  func attach(to host: UIView) {
    self.host = host
    for recognizer in [handlePan, hold, doubleTap, tripleTap, clearTap] as [UIGestureRecognizer] {
      host.addGestureRecognizer(recognizer)
    }
    host.addInteraction(menu)
  }

  /** Clears the Selection. */
  func clear() {
    menu.dismissMenu()
    text.selection = nil
  }

  /** Takes the screen's lines. A Selection of lines numbered anew goes. */
  func show(_ screen: TerminalScreen?) {
    guard let screen else {
      epoch = nil
      return clear()
    }
    if epoch != screen.place.epoch {
      epoch = screen.place.epoch
      clear()
    }
    text.columns = max(1, Int(screen.columns))
    let last = screen.place.screen + UInt64(screen.rows) - 1
    text.lines = min(screen.place.oldest, last)...last
    text.drawn = screen.first...(screen.first + UInt64(max(1, screen.lines.count)) - 1)
    text.refresh()
  }

  /** The Selection as the terminal copies it: its cells, both ends included. */
  var copied: TerminalSelection? {
    guard let range = text.selection, let epoch, !range.isEmpty else { return nil }
    let end =
      range.to.column > 0
      ? (range.to.line, range.to.column - 1) : (range.to.line - 1, text.columns - 1)
    return TerminalSelection(
      epoch: epoch, startLine: range.from.line, startColumn: UInt16(range.from.column),
      endLine: end.0, endColumn: UInt16(end.1))
  }

  // MARK: Taps

  private func tap(_ taps: Int, _ action: Selector) -> UITapGestureRecognizer {
    let tap = UITapGestureRecognizer(target: self, action: action)
    tap.numberOfTapsRequired = taps
    tap.delegate = self
    return tap
  }

  @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
    tapped(at: tap.location(in: text), clicks: 2)
  }

  @objc private func tripleTapped(_ tap: UITapGestureRecognizer) {
    tapped(at: tap.location(in: text), clicks: 3)
  }

  /** Selects the word or line at `point` and offers Copy, or clears the Selection on a blank. */
  private func tapped(at point: CGPoint, clicks: UInt8) {
    if selectAt(point, clicks: clicks) { showMenu() } else { clear() }
  }

  @objc private func cleared() {
    clear()
  }

  /** Selects the word or line at `point`. Whether there was one. */
  @discardableResult
  private func selectAt(_ point: CGPoint, clicks: UInt8) -> Bool {
    let cell = text.cell(at: point)
    guard let found = select?(cell.line, UInt16(cell.column), clicks) else { return false }
    epoch = found.epoch
    text.selection = TerminalRange(
      from: text.position(line: found.startLine, column: Int(found.startColumn)),
      to: text.position(line: found.endLine, column: Int(found.endColumn) + 1))
    return true
  }

  // MARK: Touch and hold

  @objc private func held(_ hold: UILongPressGestureRecognizer) {
    let point = hold.location(in: text)
    switch hold.state {
    case .began:
      menu.dismissMenu()
      guard selectAt(point, clicks: 2), let selection = text.selection else { return }
      anchor = selection
      dragging = nil
      loupe = UITextLoupeSession.begin(at: point, fromSelectionWidgetView: nil, in: text)
      startAutoscroll(at: hold.location(in: host))
    case .changed:
      lastPoint = hold.location(in: host)
      extend(to: point)
    default:
      finishDrag()
    }
  }

  /** Extends the Selection the hold started from to `point`. */
  private func extend(to point: CGPoint) {
    guard let anchor else { return }
    let at = text.boundary(at: point)
    text.selection =
      at < anchor.from
      ? TerminalRange(from: at, to: anchor.to)
      : TerminalRange(from: anchor.from, to: max(at, anchor.to))
    loupe?.move(to: point, withCaretRect: text.caretRect(for: at), trackingCaret: true)
  }

  // MARK: Handles

  @objc private func handleDragged(_ pan: UIPanGestureRecognizer) {
    switch pan.state {
    case .began:
      menu.dismissMenu()
      let point = pan.location(in: text)
      loupe = UITextLoupeSession.begin(at: point, fromSelectionWidgetView: nil, in: text)
      startAutoscroll(at: pan.location(in: host))
    case .changed:
      lastPoint = pan.location(in: host)
      moveHandle(to: pan.location(in: text))
    default:
      finishDrag()
    }
  }

  /** Moves the dragged end to `point`, less the grip; past the other end, they trade places. */
  private func moveHandle(to point: CGPoint) {
    guard let selection = text.selection, let dragging else { return }
    let point = CGPoint(x: point.x - grip.x, y: point.y - grip.y)
    var at = text.boundary(at: point)
    let fixed = dragging == .start ? selection.to : selection.from
    if at == fixed {
      // An end never meets the other: the Selection keeps a cell.
      at = text.position(line: at.line, column: at.column + (dragging == .start ? -1 : 1))
    }
    if at < fixed {
      text.selection = TerminalRange(from: at, to: fixed)
      self.dragging = .start
    } else {
      text.selection = TerminalRange(from: fixed, to: at)
      self.dragging = .end
    }
    loupe?.move(to: point, withCaretRect: text.caretRect(for: at), trackingCaret: true)
  }

  /** The end of the Selection a touch at `point` grabs, and where the touch is from it. */
  private func grabbed(at point: CGPoint) -> (End, CGPoint)? {
    guard let selection = text.selection else { return nil }
    let start = text.caretRect(for: selection.from)
    let end = text.caretRect(for: selection.to)
    // A handle's knob sits above the start and below the end, as the system draws them.
    let anchors: [(End, CGPoint)] = [
      (.start, CGPoint(x: start.minX, y: start.midY)), (.end, CGPoint(x: end.minX, y: end.midY)),
    ]
    let reach = max(text.cell.height * 1.5, 28)
    let near = anchors.map { ($0.0, $0.1, hypot(point.x - $0.1.x, point.y - $0.1.y)) }
      .filter { $0.2 <= reach }
      .min { $0.2 < $1.2 }
    return near.map { ($0.0, CGPoint(x: point.x - $0.1.x, y: point.y - $0.1.y)) }
  }

  // MARK: Dragging

  private func finishDrag() {
    loupe?.invalidate()
    loupe = nil
    anchor = nil
    dragging = nil
    autoscroll?.invalidate()
    autoscroll = nil
    if active { showMenu() }
  }

  /** Scrolls on while the finger is near the top or bottom of the lines. */
  private func startAutoscroll(at point: CGPoint) {
    lastPoint = point
    autoscroll?.invalidate()
    let link = CADisplayLink(target: self, selector: #selector(autoscrolled(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    link.add(to: .main, forMode: .common)
    autoscroll = link
  }

  @objc private func autoscrolled(_ link: CADisplayLink) {
    let area = visible()
    let edge = max(text.cell.height * 2, 44)
    let into: CGFloat =
      lastPoint.y < area.minY + edge
      ? -(area.minY + edge - lastPoint.y) : lastPoint.y > area.maxY - edge
        ? lastPoint.y - (area.maxY - edge) : 0
    guard into != 0, let host else { return }
    // Faster the further in, up to a screen's height a second.
    let speed = area.height * min(1, into.magnitude / edge) * (into < 0 ? -1 : 1)
    onAutoscroll?(speed * CGFloat(link.targetTimestamp - link.timestamp))
    let point = host.convert(lastPoint, to: text)
    if dragging != nil { moveHandle(to: point) } else { extend(to: point) }
  }

  // MARK: Edit menu

  /** Offers Copy again once the lines stop, as iOS does after text scrolls, if it is in view. */
  func rest() {
    guard let selection = text.selection, let host, dragging == nil, anchor == nil else { return }
    let shown = text.selectionRects(for: selection).contains {
      text.convert($0.rect, to: host).intersects(visible())
    }
    if shown { showMenu() }
  }

  private func showMenu() {
    guard let selection = text.selection, let host else { return }
    let rect = text.firstRect(for: selection)
    let point = text.convert(CGPoint(x: rect.midX, y: rect.minY), to: host)
    menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
  }

  func editMenuInteraction(
    _ interaction: UIEditMenuInteraction, targetRectFor configuration: UIEditMenuConfiguration
  ) -> CGRect {
    guard let selection = text.selection, let host else { return .null }
    let rects = text.selectionRects(for: selection).map(\.rect)
    guard let first = rects.first else { return .null }
    return text.convert(rects.dropFirst().reduce(first) { $0.union($1) }, to: host)
  }

  // MARK: Gestures

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    switch recognizer {
    case handlePan:
      guard let (end, grip) = grabbed(at: handlePan.location(in: text)) else { return false }
      dragging = end
      self.grip = grip
      return true
    case clearTap:
      return active
    default:
      return true
    }
  }

  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    // A double tap selects a word and a third makes it the line, as in iOS text; the tap that
    // raises the keyboard still comes.
    let taps: [UIGestureRecognizer] = [doubleTap, tripleTap, clearTap]
    return taps.contains(recognizer) && (taps.contains(other) || other is UITapGestureRecognizer)
  }
}
