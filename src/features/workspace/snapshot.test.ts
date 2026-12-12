import { describe, expect, it } from "vitest";

import type { ScreenRun } from "@/shared/machines/model";

import { mix } from "@/shared/preferences/derived-colors";

import {
  cardZoom,
  contrast,
  largestZoom,
  PAGE_TEXT_SIDE,
  previewSize,
  stateColor,
  textBottom,
  TILE_TEXT,
} from "./snapshot";

it("says how far down its page a snapshot's last line with text ends", () => {
  const run = (text: string) => ({ text }) as ScreenRun;
  const rows = [[run("$ ls")], [run("  ")], [run("a b")], [], [run(" ")]];
  // Three lines down to the last with text, under the top padding, at the scale drawn.
  expect(textBottom(rows, TILE_TEXT, 2)).toBe((TILE_TEXT.vertical + 3 * TILE_TEXT.lineHeight) * 2);
  expect(textBottom([[run(" ")], []], TILE_TEXT, 2)).toBe(0);
  expect(textBottom(undefined, TILE_TEXT, 2)).toBe(0);
});

it("reads as much of every Pane as a tile or the page could show, in steps of 8", () => {
  const phone = { width: 402, height: 874 };
  const size = previewSize(phone, 13);
  expect(size).toEqual({ columns: 112, rows: 104 });
  // More than the page shows at 13 points, whatever the font's cells: it zooms into the same screen.
  const page = {
    columns: (phone.width - 2 * PAGE_TEXT_SIDE) / (13 * 0.6),
    rows: phone.height / 13,
  };
  expect(size.columns).toBeGreaterThan(page.columns);
  expect(size.rows).toBeGreaterThan(page.rows);
  // A smaller font than a tile's fits more on the page.
  expect(previewSize(phone, 5).columns).toBeGreaterThan(size.columns);
  // A small change of layout asks for the same size.
  expect(previewSize({ width: 400, height: 870 }, 13)).toEqual(size);
  expect(previewSize({ width: 0, height: 0 }, 13)).toEqual({ columns: 8, rows: 8 });
});

it("asks for all a tile shows of a Pane on a large window, which libspaceterm fits to the Machine", () => {
  // 376 x 184 at a tile's text: what a work 3.4 Machine sends.
  expect(previewSize({ width: 1400, height: 1600 }, 13)).toEqual({ columns: 376, rows: 184 });
  expect(previewSize({ width: 1800, height: 1600 }, 13)).toEqual({ columns: 480, rows: 184 });
});

describe("a tile's text", () => {
  // JetBrains Mono's cell on the page at 13 points.
  const cell = { width: 7.8, height: 19 };
  const pane = (sourceColumns: number, sourceRows: number) => ({ sourceColumns, sourceRows });
  /** How far the Pane's grid reaches across and down a tile drawn at `zoom`, its inset included. */
  const reach = (columns: number, rows: number, zoom: number) => ({
    width: TILE_TEXT.horizontal + (columns * cell.width) / zoom,
    height: TILE_TEXT.vertical + (rows * cell.height) / zoom,
  });

  it("fills a tall, narrow tile with every row of a 48 x 34 Pane, cut at the right", () => {
    const card = { width: 180, height: 560 };
    const zoom = cardZoom(card, pane(48, 34), cell, 13);
    const drawn = reach(48, 34, zoom);
    expect(drawn.height).toBeCloseTo(card.height);
    expect(drawn.width).toBeGreaterThan(card.width);
    // Larger than at the fixed tile text, which filled some 60% of it.
    expect(13 / zoom).toBeGreaterThan(TILE_TEXT.size);
  });

  it("fills a wide tile with every column of a tall Pane, cut at the bottom", () => {
    const card = { width: 380, height: 230 };
    const zoom = cardZoom(card, pane(60, 80), cell, 13);
    const drawn = reach(60, 80, zoom);
    expect(drawn.width).toBeCloseTo(card.width);
    expect(drawn.height).toBeGreaterThan(card.height);
  });

  it("draws a small Pane no larger than the page, leaving its tile short", () => {
    const card = { width: 380, height: 560 };
    expect(cardZoom(card, pane(20, 5), cell, 13)).toBe(1);
    const drawn = reach(20, 5, 1);
    expect(drawn.width).toBeLessThan(card.width);
    expect(drawn.height).toBeLessThan(card.height);
  });

  it("draws a large Pane at a tile's text at the least, still cut on both sides", () => {
    const card = { width: 180, height: 230 };
    const zoom = cardZoom(card, pane(300, 120), cell, 13);
    expect(zoom).toBe(largestZoom(13));
    const drawn = reach(300, 120, zoom);
    expect(drawn.width).toBeGreaterThan(card.width);
    expect(drawn.height).toBeGreaterThan(card.height);
    // The read covers what the tile shows at that text, up to the window's size.
    const window = { width: 402, height: 874 };
    const read = previewSize(window, 13);
    expect(read.columns * (cell.width / zoom)).toBeGreaterThan(window.width);
    expect(read.rows * (cell.height / zoom)).toBeGreaterThan(window.height);
  });

  it("draws a Pane with no screen yet at a tile's text", () => {
    expect(cardZoom({ width: 180, height: 230 }, undefined, cell, 13)).toBe(13 / TILE_TEXT.size);
    expect(cardZoom({ width: 180, height: 230 }, pane(0, 0), cell, 13)).toBe(largestZoom(13));
  });
});

describe("a Session state's color", () => {
  it("fades the theme's text as far as it keeps 4.5:1 contrast", () => {
    // SpaceTerm Light: 55% of #242424 over white would be about 3.6:1.
    const light = { foreground: "#242424", background: "#ffffff" };
    expect(contrast(stateColor(light), light.background)).toBeGreaterThanOrEqual(4.5);
    expect(stateColor(light)).not.toBe(light.foreground);
    // SpaceTerm Dark keeps 4.5:1 at the full fade.
    const dark = { foreground: "#d8d8d8", background: "#000000" };
    expect(stateColor(dark)).toBe(mix(dark.foreground, dark.background, 0.45));
    expect(contrast(stateColor(dark), dark.background)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps a theme's own text where that has less contrast", () => {
    const dim = { foreground: "#777777", background: "#555555" };
    expect(stateColor(dim)).toBe(dim.foreground);
  });

  it("measures contrast as WCAG does", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrast("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });
});
