import Libspaceterm
import UIKit

/**
 * Selects the terminal's text as iOS selects text, with Desktop's words and lines. A touch and
 * hold selects the word under it and a drag from there extends the Selection; a double tap selects
 * a word and a triple tap the logical line, wrapped rows included. The Selection's handles drag
 * its ends, and a drag near the top or bottom scrolls on. The system's magnifier follows the
 * finger, and the edit menu offers Copy and Paste once the finger lifts. A tap away clears the
 * Selection. As in iOS text, a touch and hold on no word, or a tap on the cursor while the
 * keyboard is up, offers Paste. While the program takes taps as clicks, only a touch and hold
 * selects, as Shift does on Desktop while a program tracks the mouse. A Selection made on a link
 * offers Open Link too, as Desktop's context menu does on one.
 */
final class TextSelection: NSObject, UIGestureRecognizerDelegate, UIEditMenuInteractionDelegate {
  let text = TerminalText()
  /** The word, or with 3 clicks the line, at a cell, by Desktop's rules. */
  var select: ((UInt64, UInt16, UInt8) -> TerminalSelection?)?
  /**
   * The Selection as it stands on the latest screen, by the terminal's rules: `nil` once its text
   * or its lines went.
   */
  var keep: ((TerminalSelection) -> TerminalSelection?)?
  /** The web address a cell links to, if any. */
  var link: ((UInt64, UInt16) -> String?)?
  /** The person starts moving an end of the Selection. */
  var onChange: (() -> Void)?
  /** Open Link, with what the edit menu calls it. */
  var onOpenLink: ((String) -> Void)?
  var openLinkTitle = ""
  /** Scrolls the lines by points, positive toward newer lines. */
  var onAutoscroll: ((CGFloat) -> Void)?
  /** The area the lines show in, in the host's coordinates, where a drag scrolls near its edges. */
  var visible: () -> CGRect = { .zero }
  /** Whether the keyboard is up, so the cursor is where typing and a paste go. */
  var typing: () -> Bool = { false }
  /** Whether taps go to the program as clicks: a double or triple tap selects nothing then, and a
   * tap on the cursor offers no Paste. */
  var programTaps = false {
    didSet {
      doubleTap.isEnabled = !programTaps
      tripleTap.isEnabled = !programTaps
    }
  }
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
  /** Selects a word. */
  private lazy var doubleTap = tap(2, #selector(doubleTapped(_:)))
  private lazy var tripleTap = tap(3, #selector(tripleTapped(_:)))
  /** Clears the Selection or, on the cursor, offers Paste, once no double or triple tap comes. */
  private lazy var singleTap: UITapGestureRecognizer = {
    let tap = tap(1, #selector(tappedOnce(_:)))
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
  /**
   * Where the finger of a hold landed, in the host's coordinates, until it moves as far as the hold
   * allows before it begins. The lines may move under a finger that stays, as when the keyboard's
   * room changes, and the Selection stays what the finger landed on until the finger itself moves.
   */
  private var landed: CGPoint?
  /** The cursor's cell, where a tap offers Paste while the keyboard is up. */
  private var cursor: TerminalPosition?
  /** A touch and hold on no word, which offers Paste where it lifts. */
  private var holdingBlank = false
  /** Where the edit menu points when it offers only Paste, in the host's coordinates. */
  private var pasteTarget: CGRect?
  private var menuShown = false
  /** The cell the touch that made the Selection was on, whose link Open Link opens. */
  private var touched: TerminalPosition?
  /**
   * Where the first tap of a double or triple tap landed on the lines. They may have slid since,
   * as when that tap raised the keyboard, so the taps select what was under the finger.
   */
  private var firstTap = CGPoint.zero

  private enum End { case start, end }

  /** Whether there is a Selection. */
  var active: Bool { text.selection != nil }
  /** Whether a tap now goes to the Selection or the edit menu, not to the keyboard. */
  var takesTap: Bool { active || menuShown }

  /** Takes touches on `host`, the terminal's view. */
  func attach(to host: UIView) {
    self.host = host
    for recognizer in [handlePan, hold, doubleTap, tripleTap, singleTap] as [UIGestureRecognizer] {
      host.addGestureRecognizer(recognizer)
    }
    host.addInteraction(menu)
  }

  /** Clears the Selection. */
  func clear() {
    menu.dismissMenu()
    text.selection = nil
    touched = nil
  }

  /**
   * Takes the screen's lines. A Selection of lines numbered anew goes, as does one the terminal no
   * longer keeps, as once `clear` erases its text.
   */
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
    cursor = screen.cursor.map { text.position(line: $0.line, column: Int($0.column)) }
    keepSelection()
    text.refresh()
  }

  /** Keeps the Selection as the terminal keeps it, which may start it further on or end it. */
  private func keepSelection() {
    guard let range = text.selection, let keep, let asked = copied else { return }
    guard let kept = keep(asked) else { return clear() }
    if kept != asked {
      text.selection = TerminalRange(
        from: text.position(line: kept.startLine, column: Int(kept.startColumn)), to: range.to)
    }
  }

  /** The Selection as the terminal copies it: its cells, both ends included. */
  var copied: TerminalSelection? {
    guard let range = text.selection, let epoch, !range.isEmpty,
      range.to.line > 0 || range.to.column > 0
    else { return nil }
    let end =
      range.to.column > 0
      ? (range.to.line, range.to.column - 1) : (range.to.line - 1, text.columns - 1)
    // A range that covers no whole cell, as one from a line's end to the next line's start,
    // copies nothing.
    let cells = 0..<text.columns
    guard cells.contains(range.from.column), cells.contains(end.1),
      (range.from.line, range.from.column) <= end
    else { return nil }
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
    tapped(at: firstTap, clicks: 2)
  }

  @objc private func tripleTapped(_ tap: UITapGestureRecognizer) {
    tapped(at: firstTap, clicks: 3)
  }

  /** Selects the word or line at `point` and offers Copy, or clears the Selection on a blank. */
  private func tapped(at point: CGPoint, clicks: UInt8) {
    if selectAt(point, clicks: clicks) { showMenu() } else { clear() }
  }

  @objc private func tappedOnce(_ tap: UITapGestureRecognizer) {
    if active { return clear() }
    if menuShown { return menu.dismissMenu() }
    guard let cursor else { return }
    offerPaste(at: cellRect(cursor))
  }

  /** Whether `point`, in the text's coordinates, is on the cursor while the keyboard is up. */
  private func onCursor(_ point: CGPoint) -> Bool {
    guard typing(), let cursor else { return false }
    // As wide as a finger, as iOS is with its insertion point.
    let cell = cellRect(cursor)
    let reach = (x: max(0, 44 - cell.width) / 2, y: max(0, 44 - cell.height) / 2)
    return cell.insetBy(dx: -reach.x, dy: -reach.y).contains(point)
  }

  private func cellRect(_ position: TerminalPosition) -> CGRect {
    CGRect(
      x: text.x(of: position.column), y: text.y(of: position.line), width: text.cell.width,
      height: text.cell.height)
  }

  /** Selects the word or line at `point`. Whether there was one. */
  @discardableResult
  private func selectAt(_ point: CGPoint, clicks: UInt8) -> Bool {
    let cell = text.cell(at: point)
    guard let found = select?(cell.line, UInt16(cell.column), clicks) else { return false }
    touched = cell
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
      holdingBlank = false
      guard selectAt(point, clicks: 2), let selection = text.selection else {
        clear()
        holdingBlank = true
        return
      }
      anchor = selection
      dragging = nil
      loupe = UITextLoupeSession.begin(at: point, fromSelectionWidgetView: nil, in: text)
      landed = hold.location(in: host)
      startAutoscroll(at: hold.location(in: host))
    case .changed:
      lastPoint = hold.location(in: host)
      if let landed {
        let moved = max(abs(lastPoint.x - landed.x), abs(lastPoint.y - landed.y))
        guard moved > hold.allowableMovement else { return }
        self.landed = nil
      }
      extend(to: point)
    default:
      if holdingBlank {
        holdingBlank = false
        if hold.state == .ended { offerPaste(at: cellRect(text.cell(at: point))) }
      } else {
        finishDrag()
      }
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
      // The Selection is the person's own now, not what the touch was on.
      touched = nil
      onChange?()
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
      // An end never meets the other: the Selection keeps a cell, on the other side where the
      // lines end on this one.
      let forward = dragging == .end
      guard
        let beside = text.position(beside: at, forward: forward)
          ?? text.position(beside: at, forward: !forward)
      else { return }
      at = beside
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
    landed = nil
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
    // Not for a finger that has yet to move, which may have landed near an edge.
    guard into != 0, landed == nil, let host else { return }
    // Faster the further in, up to a screen's height a second.
    let speed = area.height * min(1, into.magnitude / edge) * (into < 0 ? -1 : 1)
    onAutoscroll?(speed * CGFloat(link.targetTimestamp - link.timestamp))
    let point = host.convert(lastPoint, to: text)
    if dragging != nil { moveHandle(to: point) } else { extend(to: point) }
  }

  // MARK: Edit menu

  /** Offers Copy again once the lines stop, as iOS does after text scrolls, if it is in view. */
  func rest() {
    guard dragging == nil, anchor == nil, inView() else { return }
    showMenu()
  }

  /** Puts the edit menu away as the person moves the lines, as iOS text does while it scrolls. */
  func moving() {
    if menuShown { menu.dismissMenu() }
  }

  /**
   * Keeps the edit menu by the Selection as the lines move under it, and puts it away while the
   * Selection is out of view: it comes back once the lines stop with it in view.
   */
  func follow() {
    guard menuShown, pasteTarget == nil, text.selection != nil else { return }
    if inView() { menu.updateVisibleMenuPosition(animated: false) } else { menu.dismissMenu() }
  }

  /** Whether any of the Selection shows between the bars. */
  private func inView() -> Bool {
    guard let selection = text.selection, let host else { return false }
    return text.selectionRects(for: selection).contains {
      text.convert($0.rect, to: host).intersects(visible())
    }
  }

  private func showMenu() {
    guard let selection = text.selection, let host else { return }
    let rect = text.firstRect(for: selection)
    present(at: text.convert(CGPoint(x: rect.midX, y: rect.minY), to: host))
  }

  /** Offers Paste over `cell`, in the text's coordinates, when there is text to paste. */
  private func offerPaste(at cell: CGRect) {
    guard let host, UIPasteboard.general.hasStrings else { return }
    let target = text.convert(cell, to: host)
    pasteTarget = target
    present(at: CGPoint(x: target.midX, y: target.minY))
  }

  private func present(at point: CGPoint) {
    menu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: point))
  }

  func editMenuInteraction(
    _ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
    suggestedActions: [UIMenuElement]
  ) -> UIMenu? {
    guard text.selection != nil, let touched,
      let address = link?(touched.line, UInt16(touched.column))
    else {
      return UIMenu(children: suggestedActions)
    }
    let open = UIAction(title: openLinkTitle) { [weak self] _ in
      self?.clear()
      self?.onOpenLink?(address)
    }
    return UIMenu(children: suggestedActions + [open])
  }

  func editMenuInteraction(
    _ interaction: UIEditMenuInteraction, willPresentMenuFor configuration: UIEditMenuConfiguration,
    animator: any UIEditMenuInteractionAnimating
  ) {
    menuShown = true
  }

  func editMenuInteraction(
    _ interaction: UIEditMenuInteraction, willDismissMenuFor configuration: UIEditMenuConfiguration,
    animator: any UIEditMenuInteractionAnimating
  ) {
    menuShown = false
    pasteTarget = nil
  }

  func editMenuInteraction(
    _ interaction: UIEditMenuInteraction, targetRectFor configuration: UIEditMenuConfiguration
  ) -> CGRect {
    guard let selection = text.selection, let host else { return pasteTarget ?? .null }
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
    case singleTap:
      return active || menuShown || !programTaps && onCursor(singleTap.location(in: text))
    default:
      return true
    }
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if recognizer === doubleTap, touch.tapCount == 1 { firstTap = touch.location(in: text) }
    return true
  }

  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer,
    shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool {
    // A double tap selects a word and a third makes it the line, as in iOS text; the tap that
    // raises the keyboard still comes.
    let taps: [UIGestureRecognizer] = [doubleTap, tripleTap, singleTap]
    return taps.contains(recognizer) && (taps.contains(other) || other is UITapGestureRecognizer)
  }
}
