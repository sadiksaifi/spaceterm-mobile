import type { TitleLine } from "@/modules/text-metrics";
import type { Pane, SplitSide } from "@/shared/machines/model";

import { splitOf, type Split } from "./layout";

/**
 * The canvas's metrics, in points or dp. A tile is its snapshot with its name under it, so its
 * least height counts the name. A tile has no greatest size: it stretches to fill its part.
 */
export const CANVAS = {
  gap: 8,
  minWidth: 224,
  /** A tile's least height at the default text size, its name included. */
  minHeight: 230,
  /** The space the name takes under the snapshot at the default text size, the gap above it too. */
  label: 26,
  /**
   * The space between the canvas and the screen's left edge, and its right one at rest: the gap
   * between tiles, which is also the space under the header.
   */
  side: 8,
} as const;

export type Size = { width: number; height: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type Point = { x: number; y: number };

/** A Pane's place on the canvas, its name included. */
export type Tile = Rect & { pane: Pane };

export type CanvasLayout = Size & { tiles: readonly Tile[] };

/**
 * The space under every tile for its name: `height` in all, the gap above the name included, and
 * the line height every name is set at for it, in sp, where the platform sets one: `lineHeight`.
 * The name may sit under the snapshot or above it, as the platform draws its tiles.
 */
export type NameBand = { height: number; lineHeight?: number };

/** Measures closer than this are the same, as a font's line and a text's line in that font. */
const SAME = 1 / 1000;

/**
 * The space a tile's name takes under its snapshot, where `lines` measure the names on their tiles
 * in their text style at the system's text size, and `standard` is the style's line at the
 * system's default size. A name keeps its one line at every text size and in every script, so the
 * space grows and shrinks with the tallest line, and keeps the room around it that `label` has at
 * the default size: `CANVAS.label`, or the platform's own where its name takes more room. Every
 * name is set at the tallest line's height, so each draws inside its line. It has no greatest
 * size: the canvas moves its tiles apart instead. Every tile has the same space, so the tiles
 * line up.
 */
export function nameBand(
  standard: number,
  lines: readonly TitleLine[],
  label: number = CANVAS.label,
): NameBand {
  const reach = lines.length === 0 ? standard : Math.max(...lines.map(({ height }) => height));
  const height = label + Math.ceil(reach - standard - SAME);
  const set = lines.flatMap(({ lineHeight }) => (lineHeight === undefined ? [] : [lineHeight]));
  return set.length === 0 ? { height } : { height, lineHeight: Math.max(...set) };
}

/**
 * The tiles of `split` on a canvas at least `view` in size. Each split shares its space in halves
 * while both sides fit; a side that needs more gets the least it needs, and the canvas grows past
 * `view` instead of shrinking a tile under its least size. A tile's name takes `band` under its
 * snapshot, which keeps its least height. The layout mirrors SpaceTerm Desktop's: a Pane split to
 * the right sits right of its source, and one split down sits below it.
 */
export function canvasLayout(split: Split, view: Size, band: number): CanvasLayout {
  const least = need(split, band);
  const width = Math.max(view.width, least.width);
  const height = Math.max(view.height, least.height);
  const tiles: Tile[] = [];
  place(split, { x: 0, y: 0, width, height }, band, tiles);
  return { width, height, tiles };
}

/**
 * The name and width of each tile of `split` on a canvas at least `view` in size, which the space
 * for the names leaves as they are, so the names can be measured at their widths before it is known.
 */
export function namedTiles(split: Split | null, view: Size): { name: string; width: number }[] {
  if (split === null || view.width === 0) return [];
  return canvasLayout(split, view, CANVAS.label).tiles.map(({ pane, width }) => ({
    name: pane.name,
    width,
  }));
}

/**
 * The room a read of `panes`' screens covers: `window`, or the largest card of theirs on a canvas
 * the window's size where one is larger, as a canvas grows past its view for its tiles' least
 * sizes. The view is smaller than the window, which gives the cards as large or larger. A card's
 * name takes `band` under it, as on the canvas.
 */
export function previewRoom(window: Size, panes: readonly Pane[], band: number): Size {
  const split = splitOf(panes);
  if (split === null) return window;
  const { tiles } = canvasLayout(split, window, band);
  return {
    width: Math.max(window.width, ...tiles.map((tile) => tile.width)),
    height: Math.max(window.height, ...tiles.map((tile) => tile.height - band)),
  };
}

/**
 * The least size `split` takes, with every tile at its least size: its snapshot at the least it
 * has at the default text size, and its name in `band` under it.
 */
function need(split: Split, band: number): Size {
  if (split.kind === "pane") {
    return { width: CANVAS.minWidth, height: CANVAS.minHeight - CANVAS.label + band };
  }
  const first = need(split.first, band);
  const second = need(split.second, band);
  return split.axis === "row"
    ? {
        width: first.width + CANVAS.gap + second.width,
        height: Math.max(first.height, second.height),
      }
    : {
        width: Math.max(first.width, second.width),
        height: first.height + CANVAS.gap + second.height,
      };
}

/** `total` in two parts: halves when both fit, else the side that needs more gets its least. */
function share(total: number, first: number, second: number): [number, number] {
  const half = (total - CANVAS.gap) / 2;
  if (first > half) return [first, total - CANVAS.gap - first];
  if (second > half) return [total - CANVAS.gap - second, second];
  return [half, half];
}

function place(split: Split, rect: Rect, band: number, tiles: Tile[]) {
  if (split.kind === "pane") {
    tiles.push({ ...rect, pane: split.pane });
    return;
  }
  const first = need(split.first, band);
  const second = need(split.second, band);
  if (split.axis === "row") {
    const [a, b] = share(rect.width, first.width, second.width);
    place(split.first, { ...rect, width: a }, band, tiles);
    place(split.second, { ...rect, x: rect.x + a + CANVAS.gap, width: b }, band, tiles);
  } else {
    const [a, b] = share(rect.height, first.height, second.height);
    place(split.first, { ...rect, height: a }, band, tiles);
    place(split.second, { ...rect, y: rect.y + a + CANVAS.gap, height: b }, band, tiles);
  }
}

/**
 * The part of the canvas the person sees, in the canvas's own coordinates: the scroll view's
 * `viewport` scrolled to `offset`, less what the header `covered` at its top and the bar at its
 * bottom. The canvas starts `margin` into the scroll view's content.
 */
export function visibleArea(
  offset: Point,
  viewport: Size,
  covered: { top: number; bottom: number },
  margin: Point,
): Rect {
  return {
    x: offset.x - margin.x,
    y: offset.y + covered.top - margin.y,
    width: viewport.width,
    height: Math.max(viewport.height - covered.top - covered.bottom, 0),
  };
}

/** The Panes whose tiles show in `area`, in part or whole, in the order of `tiles`. */
export function tilesIn(tiles: readonly Tile[], area: Rect): string[] {
  return tiles
    .filter(
      (tile) =>
        tile.x < area.x + area.width &&
        area.x < tile.x + tile.width &&
        tile.y < area.y + area.height &&
        area.y < tile.y + tile.height,
    )
    .map((tile) => tile.pane.id);
}

/** How far past the visible edge a new tile starts when it slides in from there. */
const BEYOND = 24;

/**
 * Where a tile split from `source` starts its way to `tile`, its place in the new layout. With a
 * tile beside the source on that side, the new tile comes out from under the source, from where
 * the source was, and pushes the others along. With none, it slides in from past the edge of
 * `visible`, the part of the canvas on screen, while the source moves back to make room. `before`
 * holds where each tile was, by Pane, the source's included.
 */
export function entrance(
  tile: Rect,
  side: SplitSide,
  source: string,
  before: Readonly<Record<string, Rect>>,
  visible: Rect,
): { from: Rect; under: boolean } {
  const from = before[source];
  if (from !== undefined && beside(from, side, source, before)) return { from, under: true };
  return side === "down"
    ? { from: { ...tile, y: Math.max(tile.y, visible.y + visible.height) + BEYOND }, under: false }
    : { from: { ...tile, x: Math.max(tile.x, visible.x + visible.width) + BEYOND }, under: false };
}

/** Whether a tile other than `source` sits on `side` of it, overlapping it along that side. */
function beside(
  of: Rect,
  side: SplitSide,
  source: string,
  before: Readonly<Record<string, Rect>>,
): boolean {
  const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 - 1 && b0 < a1 - 1;
  return Object.entries(before).some(([pane, rect]) => {
    if (pane === source) return false;
    return side === "down"
      ? rect.y >= of.y + of.height - 1 &&
          overlaps(rect.x, rect.x + rect.width, of.x, of.x + of.width)
      : rect.x >= of.x + of.width - 1 &&
          overlaps(rect.y, rect.y + rect.height, of.y, of.y + of.height);
  });
}

/**
 * The scroll offset that shows all of `tile`, moving no further than it must from `offset`, or
 * `null` when it shows already. `view` is the size of the canvas's part on screen, and the offset
 * stays within the canvas, `size` in all.
 */
export function reveal(tile: Rect, offset: Point, view: Size, size: Size): Point | null {
  const along = (start: number, length: number, at: number, shown: number, total: number) => {
    let next = at;
    if (start + length > next + shown) next = start + length - shown;
    if (start < next) next = start;
    return Math.min(Math.max(next, 0), Math.max(total - shown, 0));
  };
  const x = along(tile.x, tile.width, offset.x, view.width, size.width);
  const y = along(tile.y, tile.height, offset.y, view.height, size.height);
  return x === offset.x && y === offset.y ? null : { x, y };
}
