import CoreGraphics

/// How a swiped page meets the tile it lands on: the point of the page that lands on the tile's
/// top-left corner, and how many times smaller the tile draws the page's text. It and `SwipeHold`
/// use no UIKit, so `mise run test:swift` checks them on the Mac.
struct SwipeFit: Equatable {
  var anchor: CGPoint
  var scale: CGFloat

  init(anchor: CGPoint, scale: CGFloat) {
    self.anchor = anchor
    self.scale = scale
  }

  /// A target's fit, as it says it, and as `fallback`, the swipe's own, where it says nothing.
  init(anchor: CGPoint?, scale: Double?, or fallback: SwipeFit) {
    self.init(anchor: anchor ?? fallback.anchor, scale: scale.map { CGFloat($0) } ?? fallback.scale)
  }

  /// The fit a swipe lands at: the one its target showed as the swipe `began`, which holds until
  /// the page lands, or, for a target that was not there then, the one it shows `now`. Each part a
  /// target does not say is the swipe's `own`, as is all of it with no target.
  static func landing(
    began: SwipeFit?, now target: (anchor: CGPoint?, scale: Double?)?, own: SwipeFit
  ) -> SwipeFit {
    if let began = began { return began }
    guard let target = target else { return own }
    return SwipeFit(anchor: target.anchor, scale: target.scale, or: own)
  }

  /// The page's picture landed on the tile: its top-left corner from the tile's, and its size. The
  /// point at `anchor` lands on the tile's corner, with the text at the tile's own size.
  var landed: (corner: CGPoint, size: CGFloat) {
    (CGPoint(x: -anchor.x / scale, y: -anchor.y / scale), 1 / scale)
  }

  /// The least a held page's picture is drawn at: the size it lands at, never past whole.
  var least: CGFloat { min(1, 1 / scale) }
}

/// Where a swipe holds the page: smaller the further right, with the point touched under the
/// finger, as the system's zoom out has it.
struct SwipeHold: Equatable {
  /// How much smaller the page is once a swipe has crossed the screen, as the system's zoom has it.
  static let shrink: CGFloat = 0.65

  /// The page's outline, in the points of a screen `size` large.
  var clip: CGRect
  /// The size the page's picture is drawn at in `clip`, from its top-left corner.
  var drawn: CGFloat

  /// The page a swipe that started at `start` and has moved `moved` holds, `grip` of the way from
  /// its own place. Its picture is never drawn smaller than `least`, the size it lands at, and the
  /// clip cuts it at its edges past that: landed, the page's text meets its target's at that size,
  /// and a picture drawn smaller on the way would grow back into the target as it lands, over the
  /// target's own text.
  init(size: CGSize, start: CGPoint, moved: CGPoint, grip: CGFloat, least: CGFloat) {
    let dx = max(0, moved.x)
    let scale = 1 - Self.shrink * min(1, size.width > 0 ? dx / size.width : 0)
    let held = 1 + (scale - 1) * grip
    let x = (start.x + dx - start.x * scale) * grip
    let y = (start.y + moved.y - start.y * scale) * grip
    clip = CGRect(x: x, y: y, width: size.width * held, height: size.height * held)
    drawn = 1 + (max(scale, least) - 1) * grip
  }
}

/// A card's shell around the page that lands on it: the bar over the page, the ring around its
/// other three sides, and the shell's corners.
struct SwipeShell: Equatable {
  var bar: CGFloat
  var inset: CGFloat
  var corner: CGFloat

  /// Where the page shows in a shell `size` large, `formed` of the way from no shell to a whole one.
  func well(in size: CGSize, formed: CGFloat) -> CGRect {
    let side = inset * formed
    let top = bar * formed
    return CGRect(
      x: side, y: top, width: max(0, size.width - 2 * side),
      height: max(0, size.height - top - side))
  }
}
