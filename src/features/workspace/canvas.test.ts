import { describe, expect, it } from "vitest";

import type { Pane, PaneSide } from "@/shared/machines/model";

import {
  canvasLayout,
  entrance,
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
  const layout = canvasLayout(split, VIEW);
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

  it("splits a Pane whose source is gone off the first Pane", () => {
    const { at } = layoutOf([pane("a"), pane("b", "gone", "down")]);

    expect(at.b.y).toBeGreaterThan(at.a.y);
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
    expect(previewRoom(WINDOW, [pane("a"), pane("b", "a", "right")])).toEqual(WINDOW);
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
    const room = previewRoom(WINDOW, panes);

    expect(room).toEqual({ width: 824, height: 874 });
    expect(previewSize(room, 13).columns).toBeGreaterThan(previewSize(WINDOW, 13).columns);
    // At 7.5 points, the columns read reach across the whole card.
    expect(previewSize(room, 13).columns * 7.5 * 0.5).toBeGreaterThanOrEqual(824);
  });
});
