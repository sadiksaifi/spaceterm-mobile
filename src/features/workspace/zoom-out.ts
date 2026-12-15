import type { NativeStackNavigationOptions } from "expo-router";

import type { Rect, Size } from "./content-slide";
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
 * - `shrink`: any other way in leaves the system no tile to zoom back into, so a picture of the
 *   page shrinks into the tile's card as the screen goes at once. Android has no zoom of the
 *   system's, so there every Pane screen leaves this way.
 */
export function zoomOutWay(
  enter: PaneEnter | undefined,
  os: Os,
  fromTile: boolean,
): "system" | "shrink" {
  if (os === "android") return "shrink";
  return enter === undefined && fromTile ? "system" : "shrink";
}

/**
 * A Pane screen comes in as its link says: zoomed from its tile, from a split's side, faded in over
 * a screen that shows it already, or at once. One that comes in faded or at once shows what the
 * canvas under it showed, so on Android the canvas stays drawn under it: shown again, a screen
 * the system had put away draws a few frames late. Zooming out, it never goes the way it came in
 * backward: it goes at once, under what zooms out in its place. On iOS the stack's own gestures are off for it, however it came in: its swipe back
 * would take the screen away by the animation it came in with, and expo-router blocks the zoom's
 * own gestures for a screen whose gestures are off. The one gesture that takes it away is the
 * swipe right from the left edge, which the app takes itself and zooms out by: see `EDGE_SWIPE`.
 */
export function paneTransition(
  enter: PaneEnter | undefined,
  leaving: PaneLeaving | undefined,
  os: Os,
): Pick<NativeStackNavigationOptions, "presentation" | "animation" | "gestureEnabled"> {
  const over = enter === "fade" || enter === "none";
  const animation =
    leaving === "zoom"
      ? "none"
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
 * as it swipes right: wide enough for a thumb that starts on the glass and not in the bezel. Of
 * 88 swipes measured on a phone, the furthest in landed 31 points from the edge. No other touch on
 * a Pane screen leaves it, so the terminal inside keeps every drag, pinch and swipe that lands
 * further in.
 */
export const EDGE_SWIPE = 36;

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

/**
 * How a card grows into its Pane's page, and the page lands back on its card: the system's zoom
 * out, measured on iOS 26, a critically damped spring of about 25 rad/s, at rest in about 0.3 s.
 * The swipe's own view lands the page by the same spring.
 */
export const ZOOM_SPRING = { stiffness: 625, damping: 50, mass: 1, overshootClamping: true };

/** How dark the canvas is under a Pane screen as its zoom out starts, as the system draws it. */
export const SHRINK_DIM = 0.26;
/**
 * The page's corners as the zoom out starts: about the screen's own on iOS, where the page fills
 * the screen. Android's page lies under its top app bar, with square corners.
 */
const START_RADIUS = process.env.EXPO_OS === "android" ? 0 : 55;
/** A tile's corners: its shell's, which its snapshot's sit inside. */
export const TILE_CORNER = 20;

/**
 * A Pane screen's page of `size` shrinking into `tile`, `progress` of the way, 0 to 1: the part
 * of the page from `anchor`, its top-left corner, `scale` times the tile's size, lands on the tile, as the
 * system's zoom out lands it. `clip` is the part of the page that shows, with corners of
 * `radius`; `picture` is where the page's top-left corner is, at `scale` of its size. A tile wider
 * or taller than the page's part at that scale leaves the picture short of the clip's far edges,
 * so the stage fills the clip with the page's background under the picture.
 */
export function shrinkFrame(
  shape: {
    size: Size;
    tile: Rect;
    anchor: { x: number; y: number };
    scale: number;
    shell?: { bar: number; inset: number };
  },
  progress: number,
): {
  clip: Rect;
  radius: number;
  picture: { x: number; y: number; scale: number };
  /** The room the card's shell takes inside the clip, around the page: none without a shell. */
  shell: { top: number; side: number; radius: number };
} {
  "worklet";
  const { size, tile, anchor } = shape;
  const mix = (from: number, to: number) => from + (to - from) * progress;
  const scale = mix(1, 1 / shape.scale);
  const radius = mix(START_RADIUS, TILE_CORNER);
  // The shell forms around the page as it lands: its bar over it, and its inset on the other sides.
  const side = (shape.shell?.inset ?? 0) * progress;
  return {
    clip: {
      x: mix(0, tile.x),
      y: mix(0, tile.y),
      width: mix(size.width, tile.width),
      height: mix(size.height, tile.height),
    },
    radius,
    shell: { top: (shape.shell?.bar ?? 0) * progress, side, radius: Math.max(0, radius - side) },
    // The anchor, the top-left corner of the part that lands on the tile, moves to the tile's.
    picture: {
      x: mix(anchor.x, tile.x) - anchor.x * scale,
      y: mix(anchor.y, tile.y) - anchor.y * scale,
      scale,
    },
  };
}

/** A card on the canvas as its Pane's page meets it: see `cardGrow`. */
export type GrowShape = {
  /** The card, in the stage the page fills. */
  card: Rect;
  page: Size;
  /** The page's point that is on the card's top-left corner while the page is the card's size. */
  anchor: { x: number; y: number };
  /** How many times larger the page draws the Pane's text than the card does. */
  zoom: number;
  /** The shell's bar over the card's snapshot, and its inset around the other three sides. */
  bar: number;
  inset: number;
};

/**
 * A card growing into its Pane's page, `at` of the way, 0 at the card and 1 at the page, as the
 * swipe's own view lands a page on its card, backward. The card's shell is the `frame`, which
 * grows to the page's; the `well` inside it, from the frame's corner, is where the page shows, and
 * the shell's bar and inset around it go as the frame grows. The page is drawn at `picture.scale`
 * with its top-left corner at `picture`, from the well's corner: its text is the card's own at 0
 * and the page's at 1, the same glyphs all the way. `formed` is how much of the shell is left,
 * and how much the bar's name shows.
 */
export function cardGrow(
  shape: GrowShape,
  at: number,
): {
  frame: Rect;
  radius: number;
  well: Rect;
  wellRadius: number;
  picture: { x: number; y: number; scale: number };
  formed: number;
} {
  "worklet";
  const { card, page, anchor, zoom, bar, inset } = shape;
  const mix = (from: number, to: number) => from + (to - from) * at;
  const formed = 1 - at;
  const frame = {
    x: mix(card.x, 0),
    y: mix(card.y, 0),
    width: mix(card.width, page.width),
    height: mix(card.height, page.height),
  };
  const side = inset * formed;
  const top = bar * formed;
  const radius = mix(TILE_CORNER, START_RADIUS);
  return {
    frame,
    radius,
    well: {
      x: side,
      y: top,
      width: Math.max(0, frame.width - 2 * side),
      height: Math.max(0, frame.height - top - side),
    },
    wellRadius: Math.max(0, radius - side),
    picture: {
      x: formed * (-anchor.x / zoom - inset),
      y: formed * (-anchor.y / zoom - bar),
      scale: mix(1 / zoom, 1),
    },
    formed,
  };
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
