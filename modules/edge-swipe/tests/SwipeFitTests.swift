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

@Test func aSwipeLandsAtItsTargetsFitAndAtItsOwnWhereTheTargetSaysNothing() {
  let own = SwipeFit(anchor: CGPoint(x: 8, y: 8), scale: 1.86)
  #expect(SwipeFit(anchor: nil, scale: 1.25, or: own) == SwipeFit(anchor: own.anchor, scale: 1.25))
  #expect(SwipeFit(anchor: card.anchor, scale: nil, or: own) == SwipeFit(anchor: card.anchor, scale: 1.86))
  #expect(SwipeFit(anchor: card.anchor, scale: 1.25, or: own) == card)
}
