import type { RunColor, ScreenRun } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";

/** A snapshot's text, as the mockups draw it on both platforms. */
export const SNAPSHOT_TEXT = { size: 5.5, lineHeight: 7.5, vertical: 12, horizontal: 10 };

export type SnapshotText = typeof SNAPSHOT_TEXT;

/** A tile's text on the canvas, as the prototype draws it: 7.5 points, lines 1.45 times apart. */
export const TILE_TEXT: SnapshotText = {
  size: 7.5,
  lineHeight: 7.5 * 1.45,
  vertical: 12,
  horizontal: 10,
};

/**
 * How many times larger than a tile's a Pane screen draws its text. The iOS zoom from a tile grows
 * it by this factor, so the tile's text lands on the Pane screen's and only one snapshot shows.
 */
export const PANE_TEXT_SCALE = 1.5;

/**
 * How far above the bar or the keyboard a terminal on the whole page ends its last row on iOS, the
 * same on every page and with the keyboard up or down: room for the thumb on the controls there.
 */
export const PAGE_TEXT_ROOM = 12;

/** How far above the header's lower edge its round controls end, on iOS's navigation bar. */
const HEADER_CONTROLS_END = 10;

/**
 * Where a snapshot or terminal on the whole page starts its text on iOS, from the header's lower
 * edge: as far below the header's controls as its last row ends above the bar or the keyboard.
 */
export const PAGE_TEXT_GAP = PAGE_TEXT_ROOM - HEADER_CONTROLS_END;

/**
 * How far in from the screen's sides a snapshot or terminal on the whole page has its text on iOS:
 * a margin a line's colored edge cells fill, out to the side.
 */
export const PAGE_TEXT_SIDE = 10;

/**
 * Where a snapshot on the whole page, drawn as `text` at `scale`, has its top-left corner on iOS,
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

/**
 * How `run` is colored on the Terminal Theme's `colors`. A platform that draws no `backgrounds`
 * colors a filled run's text with its fill, so a highlight stays visible on the card.
 */
export function runColors(
  run: ScreenRun,
  colors: Pick<TerminalColors, "foreground" | "background" | "normal" | "bright">,
  backgrounds: boolean,
): { foreground: string; background: string | null } {
  const color = (of: RunColor | null) => (of === null ? null : resolve(of, colors));
  const foreground = color(run.foreground) ?? colors.foreground;
  const background = color(run.background);
  const [text, fill] = run.inverse
    ? [background ?? colors.background, foreground]
    : [foreground, background];
  const shown = backgrounds ? text : (fill ?? text);
  // Faint text is drawn at half strength.
  return { foreground: run.faint ? `${shown}80` : shown, background: backgrounds ? fill : null };
}

/** The levels of each channel in xterm's 6×6×6 color cube, palette entries 16 to 231. */
const CUBE = [0x00, 0x5f, 0x87, 0xaf, 0xd7, 0xff];

/**
 * `color` as `#rrggbb`. The palette's first 16 entries are the Terminal Theme's normal and bright
 * colors; the rest are xterm's color cube and grays, which no Terminal Theme sets.
 */
function resolve(color: RunColor, colors: Pick<TerminalColors, "normal" | "bright">): string {
  if (typeof color === "string") return color;
  if (color < 8) return colors.normal[color];
  if (color < 16) return colors.bright[color - 8];
  if (color < 232) {
    const cube = color - 16;
    return hex(CUBE[Math.floor(cube / 36)], CUBE[Math.floor(cube / 6) % 6], CUBE[cube % 6]);
  }
  const gray = 8 + 10 * (color - 232);
  return hex(gray, gray, gray);
}

function hex(...channels: number[]): string {
  return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}
