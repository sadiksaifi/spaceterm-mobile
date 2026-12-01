import { expect, it } from "vitest";

import { OPEN_FOR, paneOpener } from "./open-pane";

it("opens one Pane screen for two taps that come before the stack has taken the first", () => {
  const opens = paneOpener(() => 0);
  const canvas = { routes: ["index"] };
  expect(opens(true, canvas)).toBe(true);
  expect(opens(true, canvas)).toBe(false);
});

it("opens none while a Pane screen is above the canvas", () => {
  const opens = paneOpener(() => 0);
  expect(opens(true, { routes: ["index"] })).toBe(true);
  expect(opens(false, { routes: ["index", "pane"] })).toBe(false);
});

it("opens again once the canvas is back, and after a push the stack never took", () => {
  let now = 0;
  const opens = paneOpener(() => now);
  const canvas = { routes: ["index"] };
  expect(opens(true, canvas)).toBe(true);
  expect(opens(true, { routes: ["index"] })).toBe(true);
  now = OPEN_FOR - 1;
  expect(opens(true, canvas)).toBe(true);
  expect(opens(true, canvas)).toBe(false);
  now += OPEN_FOR;
  expect(opens(true, canvas)).toBe(true);
});
