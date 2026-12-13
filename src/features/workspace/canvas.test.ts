import { describe, expect, it } from "vitest";

import type { Pane, PaneSide } from "@/shared/machines/model";

import {
  CANVAS,
  canvasLayout,
  entrance,
  nameBand,
  namedTiles,
  previewRoom,
  reveal,
  tilesIn,
  visibleArea,
  type Rect,
} from "./canvas";
import { splitOf } from "./layout";
import { previewSize } from "./snapshot";

const pane = (id: string, source: string | null = null, side: PaneSide = "right"): Pane => ({
  id,
  name: id,
  source,
  side,
  running: false,
});

/** A phone's canvas: 375 points wide less its sides, and the height between the bars. */
const VIEW = { width: 343, height: 584 };

const layoutOf = (panes: Pane[]) => {
  const split = splitOf(panes);
  if (split === null) throw new Error("no Panes");
  const layout = canvasLayout(split, VIEW, CANVAS.label);
  const at = Object.fromEntries(
    layout.tiles.map(({ pane: { id }, x, y, width, height }) => [id, { x, y, width, height }]),
  );
  return { ...layout, at };
};

describe("canvasLayout", () => {
  it("fills the view with a single tile", () => {
    const { width, height, at } = layoutOf([pane("a")]);

    expect({ width, height }).toEqual(VIEW);
    expect(at.a).toEqual({ x: 0, y: 0, ...VIEW });
  });

  it("runs a second tile across past the right edge, each at its least width", () => {
    const { width, height, at } = layoutOf([pane("a"), pane("b", "a", "right")]);

    expect({ width, height }).toEqual({ width: 408, height: 584 });
    expect(at.a).toEqual({ x: 0, y: 0, width: 200, height: 584 });
    expect(at.b).toEqual({ x: 208, y: 0, width: 200, height: 584 });
  });

  it("shares the height in halves when two stacked tiles fit", () => {
    const { height, at } = layoutOf([pane("a"), pane("b", "a", "down")]);

    expect(height).toBe(584);
    expect(at.a).toEqual({ x: 0, y: 0, width: 343, height: 288 });
    expect(at.b).toEqual({ x: 0, y: 296, width: 343, height: 288 });
  });

  it("gives the side that needs more its least size, and the other the rest", () => {
    // A left; the right column holds B beside C over D, as SpaceTerm Desktop draws it.
    const { width, height, at } = layoutOf([
      pane("a"),
      pane("b", "a", "right"),
      pane("d", "b", "down"),
      pane("c", "b", "right"),
    ]);

    expect({ width, height }).toEqual({ width: 616, height: 584 });
    expect(at.a).toEqual({ x: 0, y: 0, width: 200, height: 584 });
    expect(at.b).toEqual({ x: 208, y: 0, width: 200, height: 288 });
    expect(at.c).toEqual({ x: 416, y: 0, width: 200, height: 288 });
    expect(at.d).toEqual({ x: 208, y: 296, width: 408, height: 288 });
  });

  it("grows past the bottom for a third stacked tile, and the tile beside fills the height", () => {
    const { height, at } = layoutOf([
      pane("logs"),
      pane("api", "logs", "right"),
      pane("worker", "api", "down"),
      pane("db", "worker", "down"),
    ]);

    expect(height).toBe(3 * 230 + 2 * 8);
    expect(at.logs).toEqual({ x: 0, y: 0, width: 200, height: 706 });
    expect(at.api.height).toBe(230);
    expect(at.worker).toEqual({ x: 208, y: 238, width: 200, height: 230 });
    expect(at.db.y).toBe(476);
  });

  it("keeps each snapshot's least height when a larger text size takes more room for the names", () => {
    const panes = [pane("logs"), pane("api", "logs", "down"), pane("worker", "api", "down")];
    const split = splitOf(panes)!;
    const band = 59;
    const layout = canvasLayout(split, VIEW, band);

    // Each tile at its least height, its snapshot as tall as at the default size.
    expect(layout.tiles.map(({ height }) => height - band)).toEqual([204, 204, 204]);
    expect(layout.height).toBe(3 * (204 + band) + 2 * 8);
    expect(layout.height).toBeGreaterThan(canvasLayout(split, VIEW, CANVAS.label).height);
  });

  it("splits a Pane whose source is gone off the first Pane", () => {
    const { at } = layoutOf([pane("a"), pane("b", "gone", "down")]);

    expect(at.b.y).toBeGreaterThan(at.a.y);
  });
});

describe("nameBand", () => {
  const line = (height: number, above = 0) => ({ height, above });
  const height = (standard: number, ...heights: number[]) =>
    nameBand(
      standard,
      heights.map((each) => line(each)),
    ).height;

  it("is the band the canvas had before at the default text size", () => {
    expect(nameBand(17.9, [line(17.9), line(17.9)])).toEqual({ height: 26, offset: 0 });
    expect(height(20, 20)).toBe(CANVAS.label);
    // A Latin name measures its line a hair off the font's own.
    expect(height(17.9, 17.9004)).toBe(26);
    // With no names, as with no tiles.
    expect(nameBand(17.9, [])).toEqual({ height: 26, offset: 0 });
  });

  it("grows with the line at larger text sizes, rounded up to whole points", () => {
    // iOS Subheadline at the largest standard size and the largest accessibility size.
    expect(height(17.9, 25.06)).toBe(34);
    expect(height(17.9, 50.12)).toBe(59);
    // Title Small at Android's font scale 2.0.
    expect(height(20, 37.14)).toBe(44);
  });

  it("has no greatest size", () => {
    expect(height(17.9, 400)).toBe(26 + 383);
  });

  it("shrinks with the line at smaller text sizes", () => {
    expect(height(17.9, 14.32)).toBe(23);
  });

  it("makes room for the tallest name, one in a script whose font is taller", () => {
    // iOS: a Burmese name's line is taller than San Francisco's at the default size.
    expect(height(17.9, 17.9, 27.3, 17.9)).toBe(36);
    // Android: the line keeps its height, and the font draws past it above and below, so every
    // name moves down by what the highest one draws above.
    expect(nameBand(20, [line(20), line(27.75, 4.5)])).toEqual({ height: 34, offset: 4.5 });
  });

  it("makes room for names that reach past their lines in different ways", () => {
    // One reaches 6 above its line, which moves every name down 6; another reaches 10 below.
    const band = nameBand(20, [line(26, 6), line(30, 0)]);

    expect(band.offset).toBe(6);
    // The second, 6 down, ends 36 under the top of the space.
    expect(band.height).toBe(26 + 36 - 20);
  });
});

describe("namedTiles", () => {
  it("gives each tile's name and its width, which the space for the names leaves as it is", () => {
    const panes = [pane("logs"), pane("api", "logs", "down"), pane("db", "api", "right")];

    expect(namedTiles(splitOf(panes), VIEW)).toEqual([
      { name: "logs", width: 408 },
      { name: "api", width: 200 },
      { name: "db", width: 200 },
    ]);
    expect(namedTiles(null, VIEW)).toEqual([]);
  });
});

describe("entrance", () => {
  const visible: Rect = { x: 0, y: 0, ...VIEW };

  it("slides in from past the right edge when nothing is right of its source", () => {
    const before = { a: { x: 0, y: 0, ...VIEW } };
    const tile = { x: 208, y: 0, width: 200, height: 584 };

    expect(entrance(tile, "right", "a", before, visible)).toEqual({
      from: { ...tile, x: 343 + 24 },
      under: false,
    });
  });

  it("slides in from past the visible bottom edge when nothing is below its source", () => {
    const before = { a: { x: 0, y: 0, ...VIEW } };
    const tile = { x: 0, y: 296, width: 343, height: 288 };

    expect(entrance(tile, "down", "a", before, { ...visible, y: 100 })).toEqual({
      from: { ...tile, y: 684 + 24 },
      under: false,
    });
  });

  it("comes out from under its source when a tile is on that side", () => {
    const before = {
      a: { x: 0, y: 0, width: 200, height: 584 },
      b: { x: 208, y: 0, width: 200, height: 584 },
    };
    const tile = { x: 208, y: 0, width: 200, height: 584 };

    expect(entrance(tile, "right", "a", before, visible)).toEqual({ from: before.a, under: true });
  });

  it("ignores a tile on that side that does not overlap its source", () => {
    const before = {
      a: { x: 0, y: 0, width: 200, height: 288 },
      b: { x: 208, y: 296, width: 200, height: 288 },
    };
    const tile = { x: 208, y: 0, width: 200, height: 288 };

    expect(entrance(tile, "right", "a", before, visible).under).toBe(false);
  });
});

describe("visibleArea", () => {
  // iOS: the canvas runs under a 116-point header and starts 8 points below it, above a 90-point
  // bar, scrolled 40 points across and 100 down.
  const area = visibleArea(
    { x: 40, y: 100 },
    { width: 402, height: 874 },
    { top: 116, bottom: 90 },
    { x: 16, y: 124 },
  );

  it("is the part between the header and the bar, in the canvas's coordinates", () => {
    expect(area).toEqual({ x: 24, y: 92, width: 402, height: 668 });
    // The bar's top edge, 784 points down the screen, is 100 + 784 - 124 down the canvas.
    expect(area.y + area.height).toBe(760);
  });

  it("starts a Split Down with nothing below it past the bar's top edge", () => {
    const tile = { x: 0, y: 400, width: 200, height: 300 };
    const before = { a: { x: 0, y: 0, width: 200, height: 708 } };

    const { from } = entrance(tile, "down", "a", before, area);
    const onScreen = from.y - 100 + 124;
    expect(onScreen).toBe(808);
    expect(onScreen).toBeGreaterThanOrEqual(874 - 90);
  });
});

describe("tilesIn", () => {
  // Four Panes side by side, each at its least width, on a phone's canvas.
  const { tiles } = layoutOf([pane("a"), pane("b", "a"), pane("c", "b"), pane("d", "c")]);

  it("names the Panes whose tiles show in part or whole, and none just past the edge", () => {
    expect(tilesIn(tiles, { x: 0, y: 0, width: 343, height: 584 })).toEqual(["a", "b"]);
    // Scrolled so the view ends where the third tile starts, 416 points across.
    expect(tilesIn(tiles, { x: 73, y: 0, width: 343, height: 584 })).toEqual(["a", "b"]);
    expect(tilesIn(tiles, { x: 74, y: 0, width: 343, height: 584 })).toEqual(["a", "b", "c"]);
    expect(tilesIn(tiles, { x: 624, y: 0, width: 343, height: 584 })).toEqual(["d"]);
  });

  it("names none of the tiles above or below the view", () => {
    expect(tilesIn(tiles, { x: 0, y: 584, width: 343, height: 584 })).toEqual([]);
  });
});

describe("reveal", () => {
  const size = { width: 616, height: 584 };

  it("scrolls just far enough to show a tile past the right edge", () => {
    const tile = { x: 416, y: 0, width: 200, height: 288 };

    expect(reveal(tile, { x: 0, y: 0 }, VIEW, size)).toEqual({ x: 273, y: 0 });
  });

  it("scrolls back to show a tile left of the view", () => {
    const tile = { x: 0, y: 0, width: 200, height: 288 };

    expect(reveal(tile, { x: 273, y: 0 }, VIEW, size)).toEqual({ x: 0, y: 0 });
  });

  it("leaves the canvas where it is when the tile shows already", () => {
    const tile = { x: 0, y: 0, width: 200, height: 288 };

    expect(reveal(tile, { x: 0, y: 0 }, VIEW, size)).toBeNull();
  });

  it("scrolls down to a tile under the view, within the canvas", () => {
    const tile = { x: 208, y: 476, width: 200, height: 230 };

    expect(reveal(tile, { x: 0, y: 0 }, VIEW, { width: 408, height: 706 })).toEqual({
      x: 65,
      y: 122,
    });
  });
});

describe("previewRoom", () => {
  const WINDOW = { width: 402, height: 874 };

  it("is the window while every card fits in it", () => {
    expect(previewRoom(WINDOW, [pane("a"), pane("b", "a", "right")], CANVAS.label)).toEqual(WINDOW);
  });

  it("takes in a card the canvas grows wider than the window", () => {
    // Four tiles across under one, which spans them all.
    const panes = [
      pane("a"),
      pane("b", "a", "down"),
      pane("c", "b", "right"),
      pane("d", "c", "right"),
      pane("e", "d", "right"),
    ];
    const room = previewRoom(WINDOW, panes, CANVAS.label);

    expect(room).toEqual({ width: 824, height: 874 });
    expect(previewSize(room, 13).columns).toBeGreaterThan(previewSize(WINDOW, 13).columns);
    // At 7.5 points, the columns read reach across the whole card.
    expect(previewSize(room, 13).columns * 7.5 * 0.5).toBeGreaterThanOrEqual(824);
  });

  it("leaves out the room the names take at the text size", () => {
    // Two tiles stacked in a window too short for them, so each is at its least height.
    const panes = [pane("a"), pane("b", "a", "down")];
    const short = { width: 402, height: 100 };

    expect(previewRoom(short, panes, CANVAS.label)).toEqual({ width: 402, height: 204 });
    expect(previewRoom(short, panes, 59)).toEqual({ width: 402, height: 204 });
  });
});
