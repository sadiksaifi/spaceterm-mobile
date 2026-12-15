import CoreGraphics
import Testing

@testable import SwipeFit

/// A phone's page, and a card that draws its text 1.25 times smaller from 12 by 30 points in.
private let page = CGSize(width: 402, height: 874)
private let card = SwipeFit(anchor: CGPoint(x: 12, y: 30), scale: 1.25)

private func close(_ a: CGFloat, _ b: CGFloat) -> Bool { abs(a - b) < 0.0001 }

@Test func aPageLandsWithItsAnchorOnTheCardsCornerAtTheCardsTextSize() {
  let landed = card.landed
  #expect(close(landed.size, 0.8))
  // The page's point at the anchor lands on the card's top-left corner.
  #expect(close(landed.corner.x + card.anchor.x * landed.size, 0))
  #expect(close(landed.corner.y + card.anchor.y * landed.size, 0))
}

@Test func aHeldPageIsNeverDrawnSmallerThanItLandsHoweverFarTheSwipe() {
  let start = CGPoint(x: 10, y: 400)
  for step in 0...20 {
    let moved = CGPoint(x: page.width * CGFloat(step) / 20, y: 0)
    let held = SwipeHold(size: page, start: start, moved: moved, grip: 1, least: card.least)
    #expect(held.drawn >= card.landed.size - 0.0001)
  }
  // Across the whole screen the page's outline is the system's size, and its picture the card's,
  // cut at the outline's edges.
  let across = SwipeHold(
    size: page, start: start, moved: CGPoint(x: page.width, y: 0), grip: 1, least: card.least)
  #expect(close(across.clip.width, page.width * (1 - SwipeHold.shrink)))
  #expect(close(across.drawn, card.landed.size))
}

@Test func aHeldPageShrinksWithTheSystemsZoomUntilItReachesTheSizeItLandsAt() {
  let start = CGPoint(x: 10, y: 400)
  let near = SwipeHold(
    size: page, start: start, moved: CGPoint(x: 40, y: 0), grip: 1, least: card.least)
  #expect(close(near.drawn, near.clip.width / page.width))
  #expect(near.drawn < 1)
  let gripping = SwipeHold(
    size: page, start: start, moved: CGPoint(x: page.width, y: 0), grip: 0, least: card.least)
  #expect(gripping.drawn == 1, "the page comes under the finger from its own size")
}

/// The page's own fit, as the Pane screen gives it, which differs from the card's.
private let own = SwipeFit(anchor: CGPoint(x: 8, y: 8), scale: 1.86)

@Test func aSwipeLandsAtTheFitItsTargetShowedAsItBegan() {
  let later = (anchor: Optional(CGPoint(x: 4, y: 6)), scale: Optional(1.6))
  let fit = SwipeFit.landing(began: card, now: later, own: own)
  #expect(fit == card)
  #expect(close(fit.landed.size, 0.8), "the card's text size, not the page's or a later one")
}

@Test func aSwipeWhoseTargetWasNotThereAsItBeganLandsAtTheFitItShowsNow() {
  let now = (anchor: Optional(card.anchor), scale: Optional(1.25))
  #expect(SwipeFit.landing(began: nil, now: now, own: own) == card)
  // A target that says no scale takes the page's.
  let unscaled = (anchor: Optional(card.anchor), scale: Double?.none)
  #expect(
    SwipeFit.landing(began: nil, now: unscaled, own: own)
      == SwipeFit(anchor: card.anchor, scale: own.scale))
}

@Test func aSwipeWithNoTargetLandsAtThePagesOwnFit() {
  #expect(SwipeFit.landing(began: nil, now: nil, own: own) == own)
}

@Test func aSwipeLandsAtItsTargetsFitAndAtItsOwnWhereTheTargetSaysNothing() {
  #expect(SwipeFit(anchor: nil, scale: 1.25, or: own) == SwipeFit(anchor: own.anchor, scale: 1.25))
  #expect(SwipeFit(anchor: card.anchor, scale: nil, or: own) == SwipeFit(anchor: card.anchor, scale: 1.86))
  #expect(SwipeFit(anchor: card.anchor, scale: 1.25, or: own) == card)
}

@Test func aShellsWellIsThePageWithNoShellAndTheCardsSnapshotWithAWholeOne() {
  let shell = SwipeShell(bar: 36, inset: 4, corner: 20)
  let size = CGSize(width: 224, height: 300)
  #expect(shell.well(in: size, formed: 0) == CGRect(origin: .zero, size: size))
  #expect(shell.well(in: size, formed: 1) == CGRect(x: 4, y: 36, width: 216, height: 260))
  // A shell with more bar than card leaves no well, and never a negative one.
  #expect(shell.well(in: CGSize(width: 6, height: 30), formed: 1).size == .zero)
}
