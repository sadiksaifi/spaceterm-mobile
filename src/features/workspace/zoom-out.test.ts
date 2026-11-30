import { describe, expect, it } from "vitest";

import type { PaneEnter } from "./session";
import { paneTransition, shrinkFrame, TILE_CORNER, zoomOutWay } from "./zoom-out";

const ways: PaneEnter[] = ["right", "down", "fade", "none"];
const systems = ["ios", "android"] as const;

describe("Zoom Out", () => {
  it("zooms a Pane screen from its tile back into it the system's way", () => {
    for (const os of systems) expect(zoomOutWay(undefined, os)).toBe("system");
  });

  it.each(ways)("never goes back the way a Pane screen came in %s", (enter) => {
    expect(zoomOutWay(enter, "ios")).toBe("shrink");
    expect(zoomOutWay(enter, "android")).toBe("back");
    // On iOS the picture shrinks as the screen goes at once; Android goes back as from a tile.
    expect(paneTransition(enter, "zoom", "ios").animation).toBe("none");
    expect(paneTransition(enter, "zoom", "android").animation).toBe(
      paneTransition(undefined, undefined, "android").animation,
    );
  });

  it.each(ways)("leaves no swipe back to a Pane screen that came in %s", (enter) => {
    for (const os of systems)
      expect(paneTransition(enter, undefined, os).gestureEnabled).toBe(false);
    expect(paneTransition(undefined, undefined, "ios").gestureEnabled).toBe(true);
  });

  it("still brings a split's Pane screen in from its side", () => {
    expect(paneTransition("right", undefined, "ios").animation).toBe("slide_from_right");
    expect(paneTransition("down", undefined, "android").animation).toBe("slide_from_bottom");
  });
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
