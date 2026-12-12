import type { PreviewSize, ScreenRun } from "@/shared/machines/model";
import { mix } from "@/shared/preferences/derived-colors";
import type { TerminalColors } from "@/shared/preferences/model";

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
 * for the same size. libspaceterm asks for less of a window larger than the Machine sends, as its
 * connection tells.
 */
export function previewSize(window: Size, fontSize: number): PreviewSize {
  const size = Math.min(TILE_TEXT.size, fontSize);
  const fit = (room: number, cell: number) => Math.max(8, Math.ceil(room / cell / 8) * 8);
  const columns = fit(window.width, size * 0.5);
  return { columns, rows: fit(window.height, size * 1.2) };
}

/** A cell of the live terminal on the page, in points, as the native view measures its font. */
export type Cell = { width: number; height: number };

/**
 * How many times larger than in a tile the page draws a Pane's text when the tile has nothing to
 * size it by, and at most: a tile's text, or the page's where that is smaller. `previewSize`
 * reads as much as a tile up to the window's size shows at that text, on a window no larger than
 * the Machine sends at it.
 */
export function largestZoom(fontSize: number) {
  return Math.max(1, paneTextScale(fontSize));
}

/**
 * How many times larger than in a tile `card` in size the page draws a Pane's text: as much as
 * covers the card, after its text's inset, with the Pane's own `grid` both ways at once, so the
 * screen is cut at the card's right edge or its bottom, never short of both. The Machine sends it
 * from the top-left, as the card shows it. Never below 1, so a short or narrow Pane draws no larger
 * than on the page, which leaves its card short; and never above `largestZoom`, which still covers
 * the card, cut on both sides, while the read covers what it shows. `cell` is the page's.
 */
export function cardZoom(
  card: Size,
  grid: { sourceColumns: number; sourceRows: number } | undefined,
  cell: Cell,
  fontSize: number,
  text: SnapshotText = TILE_TEXT,
): number {
  const most = largestZoom(fontSize);
  if (grid === undefined || grid.sourceColumns === 0 || grid.sourceRows === 0) return most;
  const across = (card.width - text.horizontal) / (grid.sourceColumns * cell.width);
  const down = (card.height - text.vertical) / (grid.sourceRows * cell.height);
  const covers = Math.max(across, down);
  return covers > 0 ? Math.min(most, Math.max(1, 1 / covers)) : most;
}

/**
 * How many times larger than `TILE_TEXT` a Pane screen draws its text: in the live terminal's
 * `fontSize`, over its size. The page lays its snapshot out by `TILE_TEXT` at this scale, which
 * puts its text in the same place at any scale. A tile draws at its own `cardZoom`.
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
 * A Pane's Session state, drawn where its screen would be, this many times its text's size, in
 * `stateColor`: the app's words, not the terminal's.
 */
export const STATE_TEXT = { scale: 1.6 };

/** How far a Session state's color fades toward the Terminal Theme's background, at most. */
const STATE_FADE = 0.45;
/** The least contrast a Session state keeps with the background: WCAG's for text its size. */
const STATE_CONTRAST = 4.5;

/**
 * The color a Pane's Session state is drawn in on `terminal`, as `#rrggbb`: its foreground faded
 * toward its background, as far as `STATE_FADE` goes while the two keep `STATE_CONTRAST`, so it
 * reads as quieter than the terminal's text and stays readable on any Terminal Theme. A theme
 * whose own foreground has less contrast draws it in that foreground.
 */
export function stateColor({
  foreground,
  background,
}: Pick<TerminalColors, "foreground" | "background">) {
  for (let step = Math.round(STATE_FADE * 100); step > 0; step -= 1) {
    const faded = mix(foreground, background, step / 100);
    if (contrast(faded, background) >= STATE_CONTRAST) return faded;
  }
  return foreground;
}

/** The contrast ratio of two `#rrggbb` colors, from 1 to 21, as WCAG defines it. */
export function contrast(one: string, other: string) {
  const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** The relative luminance of a `#rrggbb` color, as WCAG defines it. */
function luminance(color: string) {
  const [red, green, blue] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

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
