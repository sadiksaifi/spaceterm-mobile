import { expect, it } from "vitest";

import type { ScreenRun } from "@/shared/machines/model";

import { PAGE_TEXT_SIDE, previewSize, textBottom, TILE_TEXT } from "./snapshot";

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
