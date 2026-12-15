import { describe, expect, it } from "vitest";

import type { PaneEnter } from "./session";
import {
  cardGrow,
  paneTransition,
  riseShows,
  shownTile,
  shrinkFrame,
  TILE_CORNER,
  zoomOutWay,
} from "./zoom-out";

const ways: PaneEnter[] = ["right", "down", "fade", "none"];
const systems = ["ios", "android"] as const;

describe("Zoom Out", () => {
  it("zooms a Pane screen from its tile back into it the system's way on iOS", () => {
    expect(zoomOutWay(undefined, "ios", true)).toBe("system");
  });

  // The system zooms back only into the tile it zoomed from. A link from outside the app has none.
  it("shrinks a Pane screen a link from outside opened into its tile", () => {
    for (const os of systems) {
      expect(zoomOutWay(undefined, os, false)).toBe("shrink");
      expect(paneTransition(undefined, "zoom", os).animation).toBe("none");
    }
  });

  // Android has no zoom of the system's: a picture of the page shrinks into the tile's card.
  it("shrinks every Pane screen into its tile on Android", () => {
    for (const enter of [undefined, ...ways]) {
      for (const fromTile of [true, false]) {
        expect(zoomOutWay(enter, "android", fromTile)).toBe("shrink");
      }
    }
  });

  it.each(ways)("never goes back the way a Pane screen came in %s", (enter) => {
    for (const fromTile of [true, false]) expect(zoomOutWay(enter, "ios", fromTile)).toBe("shrink");
    // The picture shrinks as the screen goes at once.
    for (const os of systems) expect(paneTransition(enter, "zoom", os).animation).toBe("none");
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
  anchor: { x: -5, y: 100 },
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
    expect(frame.picture.x - 5 * frame.picture.scale).toBeCloseTo(16);
    expect(frame.picture.y + 100 * frame.picture.scale).toBeCloseTo(120);
    // The part that lands on the tile is the tile's size, `scale` times larger.
    expect(300 * frame.picture.scale).toBeCloseTo(200);
  });

  it("takes no room for a shell the tile has none of", () => {
    for (const at of [0, 0.5, 1]) {
      expect(shrinkFrame(shape, at).shell).toMatchObject({ top: 0, side: 0 });
    }
  });

  // A tile that is a card: the page lands in the well under its bar, inside its inset.
  it("forms a card's shell around the page as it lands", () => {
    const card = { ...shape, shell: { bar: 40, inset: 4 } };
    expect(shrinkFrame(card, 0).shell).toMatchObject({ top: 0, side: 0 });
    expect(shrinkFrame(card, 0.5).shell).toMatchObject({ top: 20, side: 2 });
    const landed = shrinkFrame(card, 1);
    expect(landed.shell).toEqual({ top: 40, side: 4, radius: TILE_CORNER - 4 });
    // The clip is the whole card, as without a shell.
    expect(landed.clip).toEqual(shape.tile);
  });
});

describe("a card growing into its Pane's page", () => {
  // A card of 224 x 300 points with a bar of 36 and an inset of 4, whose text the page draws
  // twice as large from 10 points in and 116 down.
  const grow = {
    card: { x: 8, y: 124, width: 224, height: 300 },
    page: { width: 400, height: 800 },
    anchor: { x: 10 - 4 * 2, y: 116 - 36 * 2 },
    zoom: 2,
    bar: 36,
    inset: 4,
  };

  it("starts as the card, its snapshot in the well under the bar at the card's text size", () => {
    const at = cardGrow(grow, 0);
    expect(at.frame).toEqual(grow.card);
    expect(at.radius).toBe(TILE_CORNER);
    expect(at.well).toEqual({ x: 4, y: 36, width: 216, height: 260 });
    expect(at.formed).toBe(1);
    // The page's text, half its size, starts at the well's own corner.
    expect(at.picture.scale).toBeCloseTo(0.5);
    expect(at.picture.x + 10 * at.picture.scale).toBeCloseTo(0);
    expect(at.picture.y + 116 * at.picture.scale).toBeCloseTo(0);
  });

  it("ends as the page, with nothing left of the shell around it", () => {
    const at = cardGrow(grow, 1);
    expect(at.frame).toEqual({ x: 0, y: 0, ...grow.page });
    expect(at.well).toEqual({ x: 0, y: 0, ...grow.page });
    expect(at.picture.x).toBeCloseTo(0);
    expect(at.picture.y).toBeCloseTo(0);
    expect(at.picture.scale).toBe(1);
    expect(at.formed).toBe(0);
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
