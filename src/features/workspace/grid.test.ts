import { describe, expect, it } from "vitest";

import type { Pane, Tab, Workspace } from "@/shared/machines/model";

import {
  closePaneStep,
  closeTabStep,
  expectingNone,
  expectingTab,
  listedState,
  NO_GRID_STATE,
  unexpired,
  UNLISTED_TAB_FOR,
  used,
  type GridState,
} from "./grid";

function pane(id: string, extra: Partial<Pane> = {}): Pane {
  return { id, name: id, source: null, side: "right", running: false, ...extra };
}

function tab(id: string, panes: Pane[] = [pane(`${id}-p`)]): Tab {
  return { id, name: id, panes };
}

function workspace(tabs: Tab[]): Workspace {
  return {
    id: "w",
    name: "api",
    directory: "~/srv/api",
    terminalSessions: tabs.length,
    tabs,
    worktree: null,
    group: null,
    missing: null,
  };
}

const state = (extra: Partial<GridState>): GridState => ({ ...NO_GRID_STATE, ...extra });

describe("the Tab used last", () => {
  it("is remembered first", () => {
    const [a, b] = [tab("a"), tab("b")];
    expect(used(used(used(NO_GRID_STATE, a), b), a).used).toEqual(["a", "b"]);
  });
});

describe("closing", () => {
  const idle = tab("idle");
  const busy = tab("busy", [pane("x"), pane("y", { running: true })]);
  const listed = workspace([idle, busy]);

  it("closes an idle Tab at once and asks when a command runs", () => {
    expect(closeTabStep(listed, idle)).toBe("close");
    expect(closeTabStep(listed, busy)).toBe("ask");
  });

  it("asks to Kill Workspace for the last Tab", () => {
    expect(closeTabStep(workspace([idle]), idle)).toBe("kill");
  });

  it("asks before closing a Pane that runs a command, and treats a Tab's last Pane as the Tab", () => {
    expect(closePaneStep(listed, busy, busy.panes[0])).toBe("close");
    expect(closePaneStep(listed, busy, busy.panes[1])).toBe("ask");
    expect(closePaneStep(workspace([idle]), idle, idle.panes[0])).toBe("kill");
  });
});

describe("the Tabs a grid state remembers", () => {
  it("forgets the Tabs the Machine no longer lists", () => {
    const before = state({ used: ["t3", "t1", "t2"] });

    expect(listedState(before, [tab("t1"), tab("t2")]).used).toEqual(["t1", "t2"]);
  });

  it("keeps the Tab New Tab opened until the Machine lists it", () => {
    const before = state({ used: ["new", "t1"], expecting: "new" });

    expect(listedState(before, [tab("t1")])).toBe(before);
  });

  it("is the same state when every Tab is still listed", () => {
    const before = state({ used: ["t1"] });

    expect(listedState(before, [tab("t1"), tab("t2")])).toBe(before);
  });
});

describe("a Tab the Machine answered with and has yet to list", () => {
  const answered = expectingTab(NO_GRID_STATE, "new", 1000);

  it("is expected for a while from the answer", () => {
    expect(answered).toMatchObject({ expecting: "new", until: 1000 + UNLISTED_TAB_FOR });
    expect(unexpired(answered, 1000 + UNLISTED_TAB_FOR - 1)).toBe(answered);
  });

  it("is let go of once that while is past, however long after", () => {
    expect(unexpired(answered, 1000 + UNLISTED_TAB_FOR)).toMatchObject({
      expecting: null,
      until: null,
    });
    expect(unexpired(answered, 1000 + 60 * UNLISTED_TAB_FOR).expecting).toBeNull();
  });

  it("has no time once nothing is expected", () => {
    expect(expectingNone(answered)).toMatchObject({ expecting: null, until: null });
    expect(expectingNone(NO_GRID_STATE)).toBe(NO_GRID_STATE);
  });
});
