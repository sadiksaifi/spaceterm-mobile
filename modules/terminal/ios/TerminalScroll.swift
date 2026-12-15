import Libspaceterm
import UIKit

/**
 * Moves a terminal's view through its history as any iOS scroll view moves its content: under the
 * finger point by point, gliding on after a flick at the system's deceleration, and bouncing at
 * either end. A scroll view over the terminal's lines does the moving and shows the scroll
 * indicator. Its content is the Session's lines, from the oldest the view can show to the
 * screen's last.
 *
 * While the view follows the screen, it keeps the cursor's row in view, as when the keyboard
 * covers the bottom rows or the Session's grid is a larger client's. Each line the view's top
 * moves to reaches the terminal, which draws the lines around it before the finger gets there.
 */
final class TerminalScroll: NSObject, UIScrollViewDelegate {
  /** Placed over the terminal's lines, with their frame. */
  let view = Scroller()
  /** Told the line at the view's top, fractions included, each time it moves. */
  var onTop: ((Double) -> Void)?
  /** Told the line the view starts at now and the move's serial, for the terminal. */
  var onLine: ((UInt64, UInt64) -> Void)?
  /** Told when the content's size or its top line changed. */
  var onContent: ((UInt64) -> Void)?
  /** Told when the person's move, and any glide after it, ends. */
  var onRest: (() -> Void)?
  /** Told when the person starts moving the view. */
  var onDrag: (() -> Void)?
  /** A row's height. A new one keeps the same line at the view's top. */
  var rowHeight: CGFloat = 1 {
    didSet {
      guard rowHeight != oldValue, oldValue > 0 else { return }
      placing = true
      view.contentOffset.y *= rowHeight / oldValue
      placing = false
    }
  }
  var inset = UIEdgeInsets.zero

  private var screen: TerminalScreen?
  /** The line at the content's top. It stays while the view moves, so the lines do too. */
  private var base: UInt64 = 0
  /** The last move sent, and its line. */
  private var serial: UInt64 = 0
  private var sent: UInt64?
  /**
   * What the view kept in view when it last followed the screen: the cursor's line, the screen's,
   * and the view's height. A view the person moved stays until one of them changes.
   */
  private var kept: [CGFloat]?
  /** The offset is being set here, not by the person. */
  private var placing = false
  /**
   * The line at the view's top a slide started from, the one it ends at, and how far along it is.
   */
  private var sliding: (from: Double, to: Double, fraction: Double)?

  override init() {
    super.init()
    view.delegate = self
    view.scrollsToTop = false
    view.alwaysBounceVertical = true
    view.contentInsetAdjustmentBehavior = .never
    view.backgroundColor = .clear
    // The header's controls float on the system's hard edge: a surface with a line under it, which
    // the lines blur behind and which ends at the header, so the grid's first line stays whole.
    view.topEdgeEffect.style = .hard
    // Touches go to the views under it; its pan takes them on the terminal itself.
    view.isUserInteractionEnabled = false
  }

  /** Takes vertical swipes on `host`, the terminal's view. */
  func attach(to host: UIView) {
    host.addGestureRecognizer(view.panGestureRecognizer)
  }

  /** Whether the person is moving the view, or it glides or bounces on after them. */
  var moving: Bool { view.isTracking || view.isDragging || view.isDecelerating }

  /**
   * Whether the view glides on after a flick, or a touch has just caught it: a touch now stops it
   * rather than tapping.
   */
  var gliding: Bool { view.isDecelerating || view.isDragging }

  /** Stops a glide where it is. */
  private func stop() {
    guard view.isDecelerating else { return }
    view.setContentOffset(view.contentOffset, animated: false)
  }

  /**
   * Takes the terminal's latest screen, `nil` while it has none. Moves count on across that, as the
   * terminal's screens tell the last it made whichever Session they show.
   */
  func show(_ next: TerminalScreen?) {
    let previous = screen
    screen = next
    guard let next else {
      sliding = nil
      sent = nil
      kept = nil
      return
    }
    let place = next.place
    view.isScrollEnabled = place.swipes == .history
    view.indicatorStyle = luminance(next.background) < 0.5 ? .white : .black
    if previous?.place.epoch != place.epoch {
      // The lines are numbered anew: the view starts over where the terminal has it.
      halt()
      // A slide on its way goes on over the same lines, which the new epoch may number anew.
      if let previous, let slide = sliding {
        let shift = renumbered(previous, next)
        sliding = (slide.from + shift, slide.to + shift, slide.fraction)
      } else {
        sliding = nil
      }
      base = place.oldest
      sent = nil
      kept = nil
    }
    if moving {
      sliding = nil
      resize()
      request()
    } else {
      settle()
    }
  }

  /** Starts over, as for another terminal, whose moves count from the first. */
  func reset() {
    show(nil)
    serial = 0
  }

  /** Fits the view's new size or metrics. */
  func layout() {
    view.verticalScrollIndicatorInsets = UIEdgeInsets(
      top: inset.top, left: 0, bottom: inset.bottom, right: 0)
    if moving { resize() } else { settle() }
  }

  /**
   * Slides the lines from line `line` at the view's top to where the view has them now, as the
   * keyboard moves them, so they go with it. `slide(_:)` moves them along.
   */
  func slide(from line: Double) {
    // A slide on its way starts again, toward where it was going.
    let end = sliding?.to ?? top
    sliding = nil
    guard abs(end - line) * rowHeight >= 0.5 else { return move(to: offset(of: end)) }
    sliding = (line, end, 0)
    slide(0)
  }

  /** Moves a slide `fraction` of the way, from 0 to 1, where it ends. */
  func slide(_ fraction: Double) {
    guard let sliding, !moving else {
      self.sliding = nil
      return
    }
    self.sliding = fraction < 1 ? (sliding.from, sliding.to, fraction) : nil
    // Past the content's end at times: the keyboard going down shortens it at once.
    place(offset(of: sliding.from + (sliding.to - sliding.from) * min(max(fraction, 0), 1)))
  }

  /** The line at the view's top, fractions included. */
  var top: Double {
    Double(base) + Double(view.contentOffset.y / rowHeight)
  }

  // MARK: The scroll view's moves

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    onTop?(top)
    if !placing, moving { request() }
  }

  func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
    onDrag?()
  }

  func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
    if !decelerate {
      settle()
      onRest?()
    }
  }

  func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
    settle()
    onRest?()
  }

  // MARK: Where the view is

  /** The rows that fit whole between the insets. */
  private var fits: Int {
    // A hair over, so a row that fits exactly still counts despite rounding.
    max(1, Int(room + 0.001))
  }

  /** How many rows the room between the insets holds, the part of one under the grid included. */
  private var room: Double {
    Double((view.bounds.height - inset.top - inset.bottom) / rowHeight)
  }

  /**
   * Brings the view to where the terminal has it, unless the person's last move is still on its
   * way there. A view that follows the screen keeps the cursor's row in view.
   */
  private func settle() {
    // A slide on its way settles from where it ends, then goes on toward where the view now does.
    guard let sliding else { return arrive() }
    move(to: offset(of: sliding.to))
    arrive()
    self.sliding = (sliding.from, top, sliding.fraction)
    slide(sliding.fraction)
  }

  /** Settles the view where it ends up, past any slide. */
  private func arrive() {
    guard let screen else { return }
    let place = screen.place
    if base != place.oldest {
      // Kept on the same lines while the oldest go.
      let shift = CGFloat(Int64(bitPattern: place.oldest &- base)) * rowHeight
      base = place.oldest
      resize()
      move(to: view.contentOffset.y - shift)
    } else {
      resize()
    }
    let ours = place.swipes != .history || place.scroll == serial
    guard ours else { return }
    if place.top < place.screen {
      kept = nil
      if UInt64(max(0, top.rounded(.down))) != place.top {
        move(to: offset(of: Double(place.top)))
      }
      return
    }
    let now = [
      CGFloat(screen.cursor?.line ?? .max), CGFloat(place.screen),
      view.bounds.height - inset.top - inset.bottom,
    ]
    if top < Double(place.screen) || kept != now || place.swipes != .history {
      kept = now
      move(to: offset(of: following(screen)))
    }
  }

  /**
   * The line at the top that keeps the cursor's row in view while the view follows the screen.
   * Without a cursor, the screen's rows shown stay, as a program that hides it may still draw near
   * the top. A screen shorter than the view, as one about to grow to fit it, has the history
   * above it shown when its cursor is on its last row: the terminal grows such a screen by pulling
   * that history down, so the lines stay where they are when the grown screen comes.
   */
  private func following(_ screen: TerminalScreen) -> Double {
    let place = screen.place
    let rows = Int(screen.rows)
    guard rows > fits else {
      guard let cursor = screen.cursor, cursor.line &- place.screen == UInt64(rows - 1) else {
        return Double(place.screen)
      }
      let history = Int(min(place.screen &- place.oldest, UInt64(Int.max)))
      return Double(place.screen) - Double(min(fits - rows, history))
    }
    let shown = Int(max(0, top - Double(place.screen)).rounded(.down))
    let row = screen.cursor.map { Int($0.line &- place.screen) + 1 - fits } ?? shown
    return Double(place.screen) + Double(min(max(0, row), rows - fits))
  }

  /**
   * How much further on `next`'s epoch numbers the lines `previous` showed: the cursor's line is
   * the same, or else the screen's end.
   */
  private func renumbered(_ previous: TerminalScreen, _ next: TerminalScreen) -> Double {
    let before = previous.cursor?.line ?? previous.place.screen &+ UInt64(previous.rows)
    let after = next.cursor?.line ?? next.place.screen &+ UInt64(next.rows)
    return Double(Int64(bitPattern: after &- before))
  }

  /** The content offset that puts line `line` at the view's top. */
  private func offset(of line: Double) -> CGFloat {
    CGFloat(line - Double(base)) * rowHeight
  }

  /**
   * Sizes the content from the oldest line the view can show to the screen's last, whose rows the
   * view shows at least from the top. At its end the screen's last row is the grid's, so the room
   * under the grid stays the same as the Machine catches up with a grid of another size.
   */
  private func resize() {
    guard let screen else { return }
    let place = screen.place
    let screenHeight =
      CGFloat(max(0, Int(screen.rows) - fits)) * rowHeight + view.bounds.height
    let size = CGSize(
      width: view.bounds.width,
      height: CGFloat(Int64(bitPattern: place.screen &- base)) * rowHeight + screenHeight)
    let gone = -CGFloat(Int64(bitPattern: place.oldest &- base)) * rowHeight
    placing = true
    if view.contentSize != size { view.contentSize = size }
    if view.contentInset.top != gone { view.contentInset.top = gone }
    placing = false
    onContent?(base)
  }

  /** Whether lines `first` through `last` all show between the insets, under the grid included. */
  func shows(first: UInt64, last: UInt64) -> Bool {
    Double(first) >= top.rounded(.down) && Double(last) + 1 <= top + room
  }

  /**
   * Moves the view the least that shows lines `first` through `last`, or as many of them as fit
   * from `first`, as a Find step shows its match. The person's own move goes on undisturbed.
   */
  func reveal(first: UInt64, last: UInt64) {
    guard let place = screen?.place, place.swipes == .history, !moving,
      !shows(first: first, last: last)
    else { return }
    let start = Double(first)
    let target = start < top ? start : min(start, Double(last) + 1 - Double(fits))
    sliding = nil
    move(to: offset(of: target))
    request()
  }

  /** Scrolls by `points`, positive toward newer lines, as a drag near an edge does. */
  func nudge(by points: CGFloat) {
    let before = view.contentOffset.y
    move(to: before + points)
    if view.contentOffset.y != before { request() }
  }

  /** Moves the view to `offset`, within the content. */
  private func move(to offset: CGFloat) {
    let lowest = -view.contentInset.top
    let highest = max(lowest, view.contentSize.height - view.bounds.height)
    place(min(max(offset, lowest), highest))
  }

  /** Puts the view at `offset`, wherever that is. */
  private func place(_ offset: CGFloat) {
    guard view.contentOffset.y != offset else {
      onTop?(top)
      return
    }
    placing = true
    view.contentOffset.y = offset
    placing = false
  }

  /** Tells the terminal the line the view starts at, when it moved to another. */
  private func request() {
    guard let place = screen?.place, place.swipes == .history else { return }
    let line = min(max(UInt64(max(0, top.rounded(.down))), place.oldest), place.screen)
    guard line != sent else { return }
    sent = line
    serial += 1
    onLine?(line, serial)
  }

  /** Stops the person's move or the glide after it. */
  private func halt() {
    let pan = view.panGestureRecognizer
    if pan.isEnabled {
      pan.isEnabled = false
      pan.isEnabled = view.isScrollEnabled
    }
    stop()
  }
}

/**
 * A scroll view that moves only for vertical swipes, leaving horizontal ones to the gestures
 * around the terminal, such as the one that zooms out. A touch on a glide catches it as the touch
 * lands, before the finger moves, as in any scroll view: the finger then drags on either way, and
 * another flick the same way speeds the glide up.
 */
final class Scroller: UIScrollView {
  override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    if recognizer === panGestureRecognizer, !isDecelerating {
      // A pan that begins before the finger moves caught a glide as the touch landed, though the
      // glide may have ended just then: it drags on whichever way the finger goes.
      let velocity = panGestureRecognizer.velocity(in: self)
      let moved = panGestureRecognizer.translation(in: self)
      guard velocity == .zero && moved == .zero || abs(velocity.y) > abs(velocity.x) else {
        return false
      }
    }
    return super.gestureRecognizerShouldBegin(recognizer)
  }
}

/** How light `0xRRGGBBAA` is, from 0 to 1. */
private func luminance(_ rgba: UInt32) -> CGFloat {
  let channel = { (shift: UInt32) in CGFloat((rgba >> shift) & 0xff) / 255 }
  return 0.2126 * channel(24) + 0.7152 * channel(16) + 0.0722 * channel(8)
}
