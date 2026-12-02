import type { NativeStackNavigationOptions } from "expo-router";

import type { Hold, Rect, Size } from "./content-slide";
import type { PaneEnter } from "./session";

/**
 * How a Pane screen leaves, as the Workspace sets it just before: at once after a fade, at once
 * under a slide's picture, or zooming out to the canvas however it came in.
 */
export type PaneLeaving = "fade" | "none" | "zoom";
type Os = "ios" | "android";

/**
 * How Zoom Out takes a Pane screen that came in `enter` back to its canvas, so it reads as one
 * however the screen came in. `enter` is `undefined` for a screen a link opened: a tile's, which
 * zooms it from the tile, `fromTile`, or one from outside the app.
 * - `system`: the system zooms it back into the tile it came from.
 * - `shrink`: on iOS any other way in leaves the system no tile to zoom back into, so a picture
 *   of the page shrinks into it as the screen goes at once.
 * - `back`: Android goes back as from a screen that came from its tile.
 */
export function zoomOutWay(
  enter: PaneEnter | undefined,
  os: Os,
  fromTile: boolean,
): "system" | "shrink" | "back" {
  if (os === "android") return enter === undefined ? "system" : "back";
  return enter === undefined && fromTile ? "system" : "shrink";
}

/**
 * A Pane screen comes in as its link says: zoomed from its tile, from a split's side, faded in over
 * a screen that shows it already, or at once. One that comes in faded or at once shows what the
 * canvas under it showed, so on Android the canvas stays drawn under it: shown again, a screen
 * the system had put away draws a few frames late. Zooming out, it never goes the way it came in
 * backward. On iOS the stack's own gestures are off for it, however it came in: its swipe back
 * would take the screen away by the animation it came in with, and expo-router blocks the zoom's
 * drag down and pinch for a screen whose gestures are off. The one gesture that takes it away is
 * the swipe right from the left edge, which zooms it out as Zoom Out does: see `EDGE_SWIPE`.
 */
export function paneTransition(
  enter: PaneEnter | undefined,
  leaving: PaneLeaving | undefined,
  os: Os,
): Pick<NativeStackNavigationOptions, "presentation" | "animation" | "gestureEnabled"> {
  const over = enter === "fade" || enter === "none";
  const animation =
    leaving === "zoom"
      ? os === "android"
        ? "default"
        : "none"
      : leaving === "none"
        ? "none"
        : leaving === "fade" || enter === "fade"
          ? "fade"
          : enter === "none"
            ? "none"
            : enter === "right"
              ? "slide_from_right"
              : enter === "down"
                ? "slide_from_bottom"
                : "default";
  return {
    presentation: over && os === "android" ? "transparentModal" : "card",
    animation,
    ...(os === "ios" && { gestureEnabled: false }),
  };
}

/**
 * How far from the screen's left edge, in points, a touch may land and still zoom a Pane screen out
 * as it swipes right. iOS does not publish the width of its own edge swipe, which a touch has to
 * start in the bezel for. No other touch on a Pane screen leaves it, so the terminal inside keeps
 * every drag, pinch and swipe that lands further in.
 */
export const EDGE_SWIPE = 20;

/**
 * The page of a Pane screen left as it is: where a swipe that has not moved holds it, and where
 * Zoom Out shrinks it from.
 */
export const UNHELD: Hold = { x: 0, y: 0, scale: 1 };

/** How much smaller the page is once a swipe has crossed the stage, as the system's zoom has it. */
const SWIPE_SHRINK = 0.65;

/**
 * Where a swipe that landed at `start` and has moved `moved` holds a page of `size`: smaller the
 * further right, with the point touched kept under the finger, as the system holds a screen it
 * zooms out by a swipe. A swipe back past where it landed moves the page no further left.
 */
export function swipeHold(
  start: { x: number; y: number },
  moved: { dx: number; dy: number },
  size: Size,
): Hold {
  const dx = Math.max(0, moved.dx);
  const scale = 1 - SWIPE_SHRINK * Math.min(1, size.width > 0 ? dx / size.width : 0);
  return {
    x: start.x + dx - start.x * scale,
    y: start.y + moved.dy - start.y * scale,
    scale,
  };
}

/**
 * Whether a swipe let go `dx` points right of where it landed, moving right at `vx` points a
 * second, zooms out across a stage `width` wide, or goes back. The rule and its numbers are the
 * ones react-native-screens ends its own swipe back by: where the swipe would be 0.3 s on, past
 * half the width.
 */
export function swipeCommits(lift: { dx: number; vx: number }, width: number): boolean {
  return lift.dx + lift.vx * 0.3 > width / 2;
}

/**
 * `tile` as a zoom out's target in a stage of `size`: itself while any part of it shows there, or
 * `null` for a tile scrolled out of sight or not laid out, which the zoom out fades to instead.
 */
export function shownTile(tile: Rect | null, size: Size): Rect | null {
  if (tile === null || tile.width <= 0 || tile.height <= 0) return null;
  const shows =
    tile.x < size.width &&
    tile.x + tile.width > 0 &&
    tile.y < size.height &&
    tile.y + tile.height > 0;
  return shows ? tile : null;
}

/** How dark the canvas is under a Pane screen as its zoom out starts, as the system draws it. */
export const SHRINK_DIM = 0.26;
/** The page's corners as the zoom out starts: about the screen's own. */
const START_RADIUS = 55;
/** A tile's corners, from the mockups. */
export const TILE_CORNER = 16;

/**
 * A Pane screen's page of `size` shrinking into `tile`, `progress` of the way, 0 to 1: the part
 * of the page from `anchor` down, `scale` times the tile's size, lands on the tile, as the
 * system's zoom out lands it. `clip` is the part of the page that shows, with corners of
 * `radius`; `picture` is where the page's top-left corner is, at `scale` of its size. A tile wider
 * or taller than the page's part at that scale leaves the picture short of the clip's far edges,
 * so the stage fills the clip with the page's background under the picture. The page starts from
 * where `hold` has it: its own place, or where a swipe held it.
 */
export function shrinkFrame(
  shape: { size: Size; tile: Rect; anchor: number; scale: number },
  progress: number,
  hold: Hold = UNHELD,
): { clip: Rect; radius: number; picture: { x: number; y: number; scale: number } } {
  "worklet";
  const { size, tile, anchor } = shape;
  const mix = (from: number, to: number) => from + (to - from) * progress;
  const scale = mix(hold.scale, 1 / shape.scale);
  return {
    clip: {
      x: mix(hold.x, tile.x),
      y: mix(hold.y, tile.y),
      width: mix(size.width * hold.scale, tile.width),
      height: mix(size.height * hold.scale, tile.height),
    },
    radius: mix(START_RADIUS, TILE_CORNER),
    // The anchor, the top-left corner of the part that lands on the tile, moves to the tile's.
    picture: {
      x: mix(hold.x, tile.x),
      y: mix(hold.y + anchor * hold.scale, tile.y) - anchor * scale,
      scale,
    },
  };
}

/** `hold` taken `grip` of the way, 0 to 1, from the page's own place. */
export function gripped(hold: Hold, grip: number): Hold {
  "worklet";
  return { x: hold.x * grip, y: hold.y * grip, scale: 1 + (hold.scale - 1) * grip };
}

/**
 * How far up its way a screen that comes up from below first changes what shows, as a part of
 * that way. The screen moves nothing else, and where the page under it is empty its rising edge
 * does not show. On a stack of `height` whose bottom the bar covers by `bar`, the first change is
 * the edge reaching `coveredTo`, how far down the page the text under it ends, or what the screen
 * draws first, `ownFrom` under its top, rising past the bar: whichever comes first.
 */
export function riseShows({
  height,
  bar,
  coveredTo,
  ownFrom,
}: {
  height: number;
  bar: number;
  coveredTo: number;
  ownFrom: number;
}) {
  const floor = height - bar;
  const edge = Math.max(Math.min(coveredTo, floor), floor - ownFrom);
  return 1 - edge / height;
}
