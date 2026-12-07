import UIKit

/**
 * The terminal's lines as iOS text, read only, so the system draws a Selection over them with its
 * own highlight and handles. It lies in the scroll view's content, so the Selection moves with
 * the lines. Positions are cells: a line and a column, the column past the last cell ending the
 * line. Across lines, the Selection takes each row out to its right edge, as a terminal's does.
 */
final class TerminalText: UIView, UITextInput, UITextSelectionDisplayInteractionDelegate {
  /** The line at the content's top, and where it starts in the content. */
  var base: UInt64 = 0
  var cell = CGSize(width: 1, height: 1)
  var inset = UIEdgeInsets.zero
  var columns = 1
  /** The lines a Selection can cover: the oldest the view can show through the screen's last. */
  var lines: ClosedRange<UInt64> = 0...0
  /** The lines drawn now. A Selection shows only over them, however many lines it covers. */
  var drawn: ClosedRange<UInt64> = 0...0

  /** The Selection, or `nil`. Setting it shows it. */
  var selection: TerminalRange? {
    didSet {
      highlight.isActivated = selection != nil
      highlight.setNeedsSelectionUpdate()
    }
  }

  /** The system's highlight and handles. */
  private lazy var highlight = UITextSelectionDisplayInteraction(textInput: self, delegate: self)

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    backgroundColor = .clear
    addInteraction(highlight)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /** Shows the Selection where the lines are now, as after they moved in the content. */
  func refresh() {
    highlight.setNeedsSelectionUpdate()
  }

  // MARK: Geometry

  func y(of line: UInt64) -> CGFloat {
    inset.top + CGFloat(Int64(bitPattern: line &- base)) * cell.height
  }

  func x(of column: Int) -> CGFloat {
    inset.left + CGFloat(column) * cell.width
  }

  /** The cell under `point`, kept within the lines. */
  func cell(at point: CGPoint) -> TerminalPosition {
    let row = Int64(((point.y - inset.top) / cell.height).rounded(.down))
    let column = Int(((point.x - inset.left) / cell.width).rounded(.down))
    return position(line: line(offset: row), column: min(max(0, column), columns - 1))
  }

  /** The position nearest `point`, between cells. */
  func boundary(at point: CGPoint) -> TerminalPosition {
    let row = Int64(((point.y - inset.top) / cell.height).rounded(.down))
    let column = Int(((point.x - inset.left) / cell.width).rounded())
    return position(line: line(offset: row), column: min(max(0, column), columns))
  }

  private func line(offset row: Int64) -> UInt64 {
    let line = Int64(bitPattern: base) &+ row
    return UInt64(min(max(line, Int64(bitPattern: lines.lowerBound)), Int64(bitPattern: lines.upperBound)))
  }

  func position(line: UInt64, column: Int) -> TerminalPosition {
    TerminalPosition(line: line, column: column)
  }

  /**
   * The position one cell before `position`, or with `forward` one cell after it, across the end
   * of a line. `nil` past the lines a Selection can cover.
   */
  func position(beside position: TerminalPosition, forward: Bool) -> TerminalPosition? {
    if forward {
      if position.column < columns {
        return self.position(line: position.line, column: position.column + 1)
      }
      guard position.line < lines.upperBound else { return nil }
      return self.position(line: position.line + 1, column: 1)
    }
    if position.column > 0 {
      return self.position(line: position.line, column: position.column - 1)
    }
    guard position.line > lines.lowerBound else { return nil }
    return self.position(line: position.line - 1, column: columns - 1)
  }

  /**
   * The rows `range` covers among those drawn, each out to the right edge but its last, and
   * whether they hold its start and its end.
   */
  private func rows(for range: TerminalRange) -> [(rect: CGRect, start: Bool, end: Bool)] {
    let (from, to) = (range.from, range.to)
    let first = max(from.line, drawn.lowerBound)
    let last = min(to.line, drawn.upperBound)
    guard first <= last else { return [] }
    return (first...last).compactMap { line in
      let start = line == from.line ? from.column : 0
      let end = line == to.line ? to.column : columns
      guard end > start || from.line == to.line else { return nil }
      let rect = CGRect(
        x: x(of: start), y: y(of: line), width: CGFloat(end - start) * cell.width,
        height: cell.height)
      return (rect, line == from.line, line == to.line)
    }
  }

  // MARK: UITextInput

  var selectedTextRange: UITextRange? {
    get { selection }
    set { selection = newValue as? TerminalRange }
  }
  var markedTextRange: UITextRange? { nil }
  var markedTextStyle: [NSAttributedString.Key: Any]?
  weak var inputDelegate: UITextInputDelegate?
  lazy var tokenizer: UITextInputTokenizer = UITextInputStringTokenizer(textInput: self)
  var textInputView: UIView { self }
  var hasText: Bool { true }

  var beginningOfDocument: UITextPosition { position(line: lines.lowerBound, column: 0) }
  var endOfDocument: UITextPosition { position(line: lines.upperBound, column: columns) }

  func text(in range: UITextRange) -> String? { "" }
  func replace(_ range: UITextRange, withText text: String) {}
  func setMarkedText(_ markedText: String?, selectedRange: NSRange) {}
  func unmarkText() {}
  func insertText(_ text: String) {}
  func deleteBackward() {}

  func textRange(from fromPosition: UITextPosition, to toPosition: UITextPosition) -> UITextRange? {
    guard let from = fromPosition as? TerminalPosition, let to = toPosition as? TerminalPosition
    else { return nil }
    return from <= to ? TerminalRange(from: from, to: to) : TerminalRange(from: to, to: from)
  }

  func position(from position: UITextPosition, offset: Int) -> UITextPosition? {
    guard let position = position as? TerminalPosition else { return nil }
    let index = self.index(of: position) + offset
    guard index >= 0, index <= self.index(of: endOfDocument as! TerminalPosition) else {
      return nil
    }
    let stride = columns + 1
    return self.position(
      line: lines.lowerBound + UInt64(index / stride), column: index % stride)
  }

  func position(
    from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int
  ) -> UITextPosition? {
    guard let position = position as? TerminalPosition else { return nil }
    switch direction {
    case .left: return self.position(from: position, offset: -offset)
    case .right: return self.position(from: position, offset: offset)
    case .up, .down:
      let rows = Int64(direction == .up ? -offset : offset)
      let line = Int64(bitPattern: position.line) &+ rows
      guard line >= Int64(bitPattern: lines.lowerBound), line <= Int64(bitPattern: lines.upperBound)
      else { return nil }
      return self.position(line: UInt64(line), column: position.column)
    @unknown default: return nil
    }
  }

  func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult {
    guard let position = position as? TerminalPosition, let other = other as? TerminalPosition
    else { return .orderedSame }
    return position < other ? .orderedAscending : other < position ? .orderedDescending : .orderedSame
  }

  func offset(from: UITextPosition, to toPosition: UITextPosition) -> Int {
    guard let from = from as? TerminalPosition, let to = toPosition as? TerminalPosition else {
      return 0
    }
    return index(of: to) - index(of: from)
  }

  private func index(of position: TerminalPosition) -> Int {
    Int(Int64(bitPattern: position.line &- lines.lowerBound)) * (columns + 1) + position.column
  }

  func position(within range: UITextRange, farthestIn direction: UITextLayoutDirection)
    -> UITextPosition?
  {
    direction == .left || direction == .up ? range.start : range.end
  }

  func characterRange(byExtending position: UITextPosition, in direction: UITextLayoutDirection)
    -> UITextRange?
  {
    guard let next = self.position(from: position, in: direction, offset: 1) else { return nil }
    return textRange(from: position, to: next)
  }

  func baseWritingDirection(for position: UITextPosition, in direction: UITextStorageDirection)
    -> NSWritingDirection
  { .leftToRight }

  func setBaseWritingDirection(_ writingDirection: NSWritingDirection, for range: UITextRange) {}

  func firstRect(for range: UITextRange) -> CGRect {
    guard let range = range as? TerminalRange else { return .null }
    return rows(for: range).first?.rect ?? .null
  }

  func caretRect(for position: UITextPosition) -> CGRect {
    guard let position = position as? TerminalPosition else { return .null }
    return CGRect(x: x(of: position.column), y: y(of: position.line), width: 2, height: cell.height)
  }

  func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
    guard let range = range as? TerminalRange else { return [] }
    return rows(for: range).map {
      SelectionRect(rect: $0.rect, containsStart: $0.start, containsEnd: $0.end)
    }
  }

  func closestPosition(to point: CGPoint) -> UITextPosition? { boundary(at: point) }

  func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
    guard let range = range as? TerminalRange else { return nil }
    return min(max(boundary(at: point), range.from), range.to)
  }

  func characterRange(at point: CGPoint) -> UITextRange? {
    let cell = cell(at: point)
    return TerminalRange(from: cell, to: position(line: cell.line, column: cell.column + 1))
  }
}

/** A cell boundary: before the cell at `column` of line `line`. */
final class TerminalPosition: UITextPosition, Comparable {
  let line: UInt64
  let column: Int

  init(line: UInt64, column: Int) {
    self.line = line
    self.column = column
  }

  static func < (lhs: TerminalPosition, rhs: TerminalPosition) -> Bool {
    (lhs.line, lhs.column) < (rhs.line, rhs.column)
  }

  static func == (lhs: TerminalPosition, rhs: TerminalPosition) -> Bool {
    (lhs.line, lhs.column) == (rhs.line, rhs.column)
  }
}

/** The cells from `from` up to `to`. */
final class TerminalRange: UITextRange {
  let from: TerminalPosition
  let to: TerminalPosition

  init(from: TerminalPosition, to: TerminalPosition) {
    self.from = from
    self.to = to
  }

  override var start: UITextPosition { from }
  override var end: UITextPosition { to }
  override var isEmpty: Bool { from == to }
}

private final class SelectionRect: UITextSelectionRect {
  private let frame: CGRect
  private let starts: Bool
  private let ends: Bool

  init(rect: CGRect, containsStart: Bool, containsEnd: Bool) {
    frame = rect
    starts = containsStart
    ends = containsEnd
  }

  override var rect: CGRect { frame }
  override var writingDirection: NSWritingDirection { .leftToRight }
  override var containsStart: Bool { starts }
  override var containsEnd: Bool { ends }
  override var isVertical: Bool { false }
}
