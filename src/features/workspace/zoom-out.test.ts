import { describe, expect, it } from "vitest";

import type { PaneEnter } from "./session";
import {
  gripped,
  paneTransition,
  riseShows,
  shownTile,
  shrinkFrame,
  swipeCommits,
  swipeHold,
  TILE_CORNER,
  UNHELD,
  zoomOutWay,
} from "./zoom-out";

const ways: PaneEnter[] = ["right", "down", "fade", "none"];
const systems = ["ios", "android"] as const;

describe("Zoom Out", () => {
  it("zooms a Pane screen from its tile back into it the system's way", () => {
    for (const os of systems) expect(zoomOutWay(undefined, os, true)).toBe("system");
  });

  // The system zooms back only into the tile it zoomed from. A link from outside the app has none.
  it("shrinks a Pane screen a link from outside opened into its tile on iOS", () => {
    expect(zoomOutWay(undefined, "ios", false)).toBe("shrink");
    expect(paneTransition(undefined, "zoom", "ios").animation).toBe("none");
    expect(zoomOutWay(undefined, "android", false)).toBe("system");
  });

  it.each(ways)("never goes back the way a Pane screen came in %s", (enter) => {
    for (const fromTile of [true, false]) {
      expect(zoomOutWay(enter, "ios", fromTile)).toBe("shrink");
      expect(zoomOutWay(enter, "android", fromTile)).toBe("back");
    }
    // On iOS the picture shrinks as the screen goes at once; Android goes back as from a tile.
    expect(paneTransition(enter, "zoom", "ios").animation).toBe("none");
    expect(paneTransition(enter, "zoom", "android").animation).toBe(
      paneTransition(undefined, undefined, "android").animation,
    );
  });

  // A split creates by direction wherever it starts, and its screen gets only that push, with no
  // gesture to take it away on iOS.
  it("pushes a split's Pane screen in from its side, and nothing else", () => {
    expect(paneTransition("right", undefined, "ios")).toEqual({
      presentation: "card",
      animation: "slide_from_right",
      gestureEnabled: false,
    });
    expect(paneTransition("down", undefined, "ios")).toEqual({
      presentation: "card",
      animation: "slide_from_bottom",
      gestureEnabled: false,
    });
    expect(paneTransition("right", undefined, "android")).toEqual({
      presentation: "card",
      animation: "slide_from_right",
    });
    expect(paneTransition("down", undefined, "android")).toEqual({
      presentation: "card",
      animation: "slide_from_bottom",
    });
  });

  // Zoom Out is the way out. Android's Back is the system's, and zooms out the same way.
  it.each([undefined, ...ways])(
    "takes no gesture to leave a Pane screen come in %s on iOS",
    (enter) => {
      for (const leaving of [undefined, "fade", "none", "zoom"] as const) {
        expect(paneTransition(enter, leaving, "ios").gestureEnabled).toBe(false);
        expect(paneTransition(enter, leaving, "android").gestureEnabled).toBeUndefined();
      }
    },
  );
});

const shape = {
  size: { width: 400, height: 800 },
  tile: { x: 16, y: 120, width: 200, height: 300 },
  anchor: 100,
  scale: 1.5,
};

describe("a Pane screen shrinking into its tile", () => {
  it("starts as the whole page, where it is", () => {
    const frame = shrinkFrame(shape, 0);
    expect(frame.clip).toEqual({ x: 0, y: 0, width: 400, height: 800 });
    expect(frame.picture).toEqual({ x: 0, y: 0, scale: 1 });
  });

  it("ends with the part of the page below the header on the tile, at the tile's text size", () => {
    const frame = shrinkFrame(shape, 1);
    expect(frame.clip).toEqual(shape.tile);
    expect(frame.radius).toBe(TILE_CORNER);
    // The page's point at the anchor lands on the tile's top-left corner.
    expect(frame.picture.scale).toBeCloseTo(1 / 1.5);
    expect(frame.picture.x).toBeCloseTo(16);
    expect(frame.picture.y + 100 * frame.picture.scale).toBeCloseTo(120);
    // The part that lands on the tile is the tile's size, `scale` times larger.
    expect(300 * frame.picture.scale).toBeCloseTo(200);
  });
});

describe("a Pane screen held by a swipe from the left edge", () => {
  const size = { width: 400, height: 800 };
  const start = { x: 10, y: 300 };

  it("is where it was until the swipe moves", () => {
    expect(swipeHold(start, { dx: 0, dy: 0 }, size)).toEqual(UNHELD);
  });

  it("shrinks as the swipe goes right, with the point touched kept under the finger", () => {
    const hold = swipeHold(start, { dx: 200, dy: 40 }, size);
    expect(hold.scale).toBeCloseTo(1 - 0.65 / 2);
    // The page's point at `start` is drawn where the finger is now.
    expect(hold.x + start.x * hold.scale).toBeCloseTo(210);
    expect(hold.y + start.y * hold.scale).toBeCloseTo(340);
  });

  it("goes no further left, and grows no larger, on a swipe back past where it landed", () => {
    const hold = swipeHold(start, { dx: -30, dy: 0 }, size);
    expect(hold.scale).toBe(1);
    expect(hold.x).toBeCloseTo(0);
  });

  it("is no smaller past the stage's width", () => {
    expect(swipeHold(start, { dx: 900, dy: 0 }, size).scale).toBeCloseTo(0.35);
  });

  it("shrinks into its tile from where the swipe let it go", () => {
    const hold = swipeHold(start, { dx: 200, dy: 40 }, size);
    const from = shrinkFrame(shape, 0, hold);
    expect(from.clip.x).toBeCloseTo(hold.x);
    expect(from.clip.y).toBeCloseTo(hold.y);
    expect(from.clip.width).toBeCloseTo(400 * hold.scale);
    expect(from.clip.height).toBeCloseTo(800 * hold.scale);
    expect(from.picture.x).toBeCloseTo(hold.x);
    expect(from.picture.y).toBeCloseTo(hold.y);
    expect(from.picture.scale).toBeCloseTo(hold.scale);
    // It lands on the tile exactly as Zoom Out's picture does.
    expect(shrinkFrame(shape, 1, hold)).toEqual(shrinkFrame(shape, 1));
  });

  it("comes under the finger from its own place, and goes back there", () => {
    const hold = swipeHold(start, { dx: 200, dy: 40 }, size);
    expect(gripped(hold, 0)).toEqual(UNHELD);
    expect(gripped(hold, 1)).toEqual(hold);
    const half = gripped(hold, 0.5);
    expect(half.x).toBeCloseTo(hold.x / 2);
    expect(half.scale).toBeCloseTo((1 + hold.scale) / 2);
  });
});

describe("a swipe from the left edge let go", () => {
  it("zooms out past half the width", () => {
    expect(swipeCommits({ dx: 201, vx: 0 }, 400)).toBe(true);
    expect(swipeCommits({ dx: 200, vx: 0 }, 400)).toBe(false);
  });

  it("zooms out from a short way on a flick right, and goes back on a flick left", () => {
    expect(swipeCommits({ dx: 60, vx: 600 }, 400)).toBe(true);
    expect(swipeCommits({ dx: 260, vx: -400 }, 400)).toBe(false);
  });

  it("goes back from a short swipe let go slowly", () => {
    expect(swipeCommits({ dx: 120, vx: 100 }, 400)).toBe(false);
  });
});

describe("the tile a zoom out lands on", () => {
  const stage = { width: 400, height: 700 };

  it("is the tile while any part of it shows", () => {
    const whole = { x: 16, y: 120, width: 180, height: 300 };
    const partly = { x: 380, y: 650, width: 180, height: 300 };

    expect(shownTile(whole, stage)).toBe(whole);
    expect(shownTile(partly, stage)).toBe(partly);
  });

  it("is none for a tile scrolled out of sight, so the zoom out fades", () => {
    expect(shownTile({ x: 400, y: 120, width: 180, height: 300 }, stage)).toBeNull();
    expect(shownTile({ x: -180, y: 120, width: 180, height: 300 }, stage)).toBeNull();
    expect(shownTile({ x: 16, y: 700, width: 180, height: 300 }, stage)).toBeNull();
    expect(shownTile({ x: 16, y: -300, width: 180, height: 300 }, stage)).toBeNull();
  });

  it("is none for a tile that is not laid out", () => {
    expect(shownTile(null, stage)).toBeNull();
    expect(shownTile({ x: 0, y: 0, width: 0, height: 0 }, stage)).toBeNull();
  });
});

describe("a screen that comes up from below", () => {
  // A stack of 800 points, the bottom 80 under the bar, a label 400 under the screen's top.
  const page = { height: 800, bar: 80, ownFrom: 400 };

  it("first shows as its edge passes the bar, over a page of text down to the bar", () => {
    expect(riseShows({ ...page, coveredTo: 760 })).toBeCloseTo(0.1);
  });

  it("first shows as its edge reaches the last line, over text that ends above the bar", () => {
    expect(riseShows({ ...page, coveredTo: 560 })).toBeCloseTo(0.3);
  });

  it("first shows as its own label passes the bar, over a prompt at the top of the page", () => {
    expect(riseShows({ ...page, coveredTo: 40 })).toBeCloseTo(0.6);
    expect(riseShows({ ...page, coveredTo: 0 })).toBeCloseTo(0.6);
  });
});
