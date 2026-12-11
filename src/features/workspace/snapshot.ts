import type { PreviewSize, ScreenRun } from "@/shared/machines/model";

import type { Size } from "./canvas";

/** Where a snapshot's text starts in its frame, and how large it is. */
export type SnapshotText = {
  size: number;
  lineHeight: number;
  vertical: number;
  horizontal: number;
};

/**
 * A tile's text on the canvas, as the prototype draws it: 7.5 points, lines 1.45 times apart. A
 * tile is its live terminal's page made smaller, so its lines are as far apart as the live
 * terminal's rows at that size, close to 1.45 times.
 */
export const TILE_TEXT: SnapshotText = {
  size: 7.5,
  lineHeight: 7.5 * 1.45,
  vertical: 12,
  horizontal: 10,
};

/**
 * How much of each Pane's screen to read, read ahead included, in a window `window` in size: as
 * many columns and rows as fit across it at a tile's text, or at the live terminal's `fontSize`
 * where that is smaller, as the zoom into a Pane shows the same screen on its page. Only the
 * native view knows the font's cells, so this takes them on the small side: a monospace cell is
 * at least half its font size wide, and a row at least 1.2 times as tall. A screen larger than its
 * card is cut at the card's edges. Rounded up to a multiple of 8, so a small change of layout asks
 * for the same size.
 */
export function previewSize(window: Size, fontSize: number): PreviewSize {
  const size = Math.min(TILE_TEXT.size, fontSize);
  const fit = (room: number, cell: number) => Math.max(8, Math.ceil(room / cell / 8) * 8);
  return { columns: fit(window.width, size * 0.5), rows: fit(window.height, size * 1.2) };
}

/**
 * How many times larger than a tile's a Pane screen draws its text: in the live terminal's
 * `fontSize`, over the tile's. On iOS the zoom from a tile grows it by this factor, so the tile's
 * text lands on the Pane screen's and only one screen shows.
 */
export function paneTextScale(fontSize: number) {
  return fontSize / TILE_TEXT.size;
}

/**
 * How far above the bar or the keyboard a terminal on the whole page ends its last row, the same
 * on every page and with the keyboard up or down: room for the thumb on the controls there.
 */
export const PAGE_TEXT_ROOM = 12;

/** How far above the header's lower edge its round controls end, on iOS's navigation bar. */
const HEADER_CONTROLS_END = 10;

/**
 * Where a snapshot or terminal on the whole page starts its text, from the header's lower edge: as
 * far below the header's controls as its last row ends above the bar or the keyboard. Android's
 * top app bar ends with its controls.
 */
export const PAGE_TEXT_GAP =
  process.env.EXPO_OS === "ios" ? PAGE_TEXT_ROOM - HEADER_CONTROLS_END : PAGE_TEXT_ROOM;

/**
 * How far in from the screen's sides a snapshot or terminal on the whole page has its text: a
 * margin a line's colored edge cells fill, out to the side.
 */
export const PAGE_TEXT_SIDE = 10;

/**
 * Where a snapshot on the whole page, drawn as `text` at `scale`, has its top-left corner,
 * for its text to start `PAGE_TEXT_GAP` below the header's lower edge, `header`, and
 * `PAGE_TEXT_SIDE` in from the side: under the header, and past the page's left edge.
 */
export function pageCorner(header: number, text: SnapshotText, scale: number) {
  return {
    x: PAGE_TEXT_SIDE - text.horizontal * scale,
    y: header + PAGE_TEXT_GAP - text.vertical * scale,
  };
}

/**
 * A Pane's Session state, drawn where its screen would be, this many times its text's size, and
 * this faint: the app's words, not the terminal's.
 */
export const STATE_TEXT = { scale: 1.6, opacity: 0.55 };

/**
 * How far down its page a snapshot's last line with text ends, drawn as `text` at `scale`: 0 with
 * no text.
 */
export function textBottom(
  rows: readonly (readonly ScreenRun[])[] | undefined,
  text: SnapshotText,
  scale: number,
) {
  const last = rows?.findLastIndex((row) => row.some((run) => run.text.trim() !== "")) ?? -1;
  return last < 0 ? 0 : (text.vertical + (last + 1) * text.lineHeight) * scale;
}
