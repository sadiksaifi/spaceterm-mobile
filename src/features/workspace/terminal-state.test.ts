import { describe, expect, it } from "vitest";

import {
  coverDue,
  NO_WATCH,
  NOTICE_AFTER,
  terminalCover,
  typedUnsent,
  watched,
  type TerminalWatch,
} from "./terminal-state";

const connecting = { state: "connecting" } as const;
const live = { state: "live" } as const;

describe("terminalCover", () => {
  it("says a terminal is reconnecting only once it has been for a second", () => {
    let watch: TerminalWatch = watched(NO_WATCH, live, 0);
    watch = watched(watch, connecting, 100);
    expect(terminalCover(watch, 100 + NOTICE_AFTER - 1)).toBeNull();
    expect(coverDue(watch, 200)).toBe(100 + NOTICE_AFTER);
    // A second report of the same state keeps the time it started.
    watch = watched(watch, connecting, 900);
    expect(terminalCover(watch, 100 + NOTICE_AFTER)).toEqual({ kind: "connecting", again: true });
    expect(terminalCover(watched(watch, live, 1200), 5000)).toBeNull();
  });

  it("says so at once when typing went nowhere", () => {
    const watch = typedUnsent(watched(NO_WATCH, connecting, 0));
    expect(terminalCover(watch, 1)).toEqual({ kind: "connecting", again: false });
    // Typing while live went somewhere.
    expect(typedUnsent(watched(NO_WATCH, live, 0)).unsent).toBe(false);
  });

  it("keeps why the Pane has no shell while a start is under way", () => {
    const cause = { kind: "exited", code: 3 } as const;
    let watch = watched(NO_WATCH, { state: "ended", cause }, 0);
    expect(terminalCover(watch, 0)).toEqual({ kind: "ended", cause, starting: false });
    watch = watched(watch, { state: "starting" }, 10);
    expect(terminalCover(watch, 10)).toEqual({ kind: "ended", cause, starting: true });
    // The start ended in a reconnect, which is no longer about the ended Session.
    watch = watched(watch, connecting, 20);
    expect(terminalCover(watch, 20 + NOTICE_AFTER)).toEqual({ kind: "connecting", again: false });
  });
});
