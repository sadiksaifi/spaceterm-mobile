import { expect, it } from "vitest";

import type { ScreenRun } from "@/shared/machines/model";

import { textBottom, TILE_TEXT } from "./snapshot";

it("says how far down its page a snapshot's last line with text ends", () => {
  const run = (text: string) => ({ text }) as ScreenRun;
  const rows = [[run("$ ls")], [run("  ")], [run("a b")], [], [run(" ")]];
  // Three lines down to the last with text, under the top padding, at the scale drawn.
  expect(textBottom(rows, TILE_TEXT, 2)).toBe((TILE_TEXT.vertical + 3 * TILE_TEXT.lineHeight) * 2);
  expect(textBottom([[run(" ")], []], TILE_TEXT, 2)).toBe(0);
  expect(textBottom(undefined, TILE_TEXT, 2)).toBe(0);
});
