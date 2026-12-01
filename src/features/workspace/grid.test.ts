import { describe, expect, it } from "vitest";

import type { Pane, Tab, Workspace } from "@/shared/machines/model";

import {
  closePaneStep,
  closeTabStep,
  expectingNone,
  expectingTab,
  gridView,
  listedState,
  NO_GRID_STATE,
  pick,
  revealed,
  unexpired,
  UNLISTED_TAB_FOR,
  used,
  type GridState,
} from "./grid";

const MAIN = "/srv/api";
const FIX = "/srv/api-fix";
const PAIRING = "/srv/api-pairing";

function pane(id: string, extra: Partial<Pane> = {}): Pane {
  return {
    id,
    name: id,
    source: null,
    side: "right",
    running: false,
    controlledElsewhere: false,
    ...extra,
  };
}

function tab(id: string, worktree: string | null, panes: Pane[] = [pane(`${id}-p`)]): Tab {
  return { id, name: id, worktree, panes };
}

function workspace(tabs: Tab[], inRepository = true): Workspace {
  return {
    id: "w",
    name: "api",
    directory: "~/srv/api",
    terminalSessions: tabs.length,
    tabs,
    repository: inRepository
      ? {
          root: MAIN,
          worktrees: [
            { path: MAIN, name: "main" },
            { path: FIX, name: "fix" },
            { path: PAIRING, name: "feat/pairing" },
          ],
        }
      : null,
  };
}

const ids = (tabs: readonly Tab[]) => tabs.map((each) => each.id);
const state = (extra: Partial<GridState>): GridState => ({ ...NO_GRID_STATE, ...extra });

describe("the grid of Tabs", () => {
  const listed = workspace([tab("a", MAIN), tab("b", FIX), tab("c", MAIN), tab("gone", "/old")]);

  it("shows every Tab outside a repository", () => {
    const view = gridView(workspace([tab("a", null), tab("b", null)], false), NO_GRID_STATE);
    expect(ids(view.tabs)).toEqual(["a", "b"]);
    expect(view.worktrees).toEqual([]);
  });

  it("opens on the first Tab's Worktree, with Tabs of a Worktree Git no longer lists under the main one", () => {
    const view = gridView(listed, NO_GRID_STATE);
    expect(view.active?.name).toBe("main");
    expect(ids(view.tabs)).toEqual(["a", "c", "gone"]);
    expect(view.worktrees.map(({ worktree, active }) => [worktree.name, active])).toEqual([
      ["main", true],
      ["fix", false],
      ["feat/pairing", false],
    ]);
  });

  it("shows the picked Worktree, and the one used last once the picked one has no Tab", () => {
    expect(ids(gridView(listed, state({ picked: FIX })).tabs)).toEqual(["b"]);
    const closedFix = workspace([tab("a", MAIN), tab("c", MAIN)]);
    const view = gridView(closedFix, state({ picked: FIX, used: ["c", "b"] }));
    expect(view.active?.name).toBe("main");
  });

  it("keeps a picked Worktree with no Tab while the Tab it opened is on its way", () => {
    const view = gridView(listed, state({ picked: PAIRING, expecting: "new" }));
    expect(view.active?.name).toBe("feat/pairing");
    expect(view.tabs).toEqual([]);
  });

  it("shows the saved Tab's Worktree before any Tab is used this run", () => {
    expect(gridView(listed, NO_GRID_STATE, "b").active?.name).toBe("fix");
    expect(gridView(listed, state({ used: ["a"] }), "b").active?.name).toBe("main");
  });

  it("remembers the Tab used last first", () => {
    const after = used(used(NO_GRID_STATE, listed.tabs[0]), listed.tabs[1]);
    expect(used(after, listed.tabs[0]).used).toEqual(["a", "b"]);
  });
});

describe("closing", () => {
  const idle = tab("idle", MAIN);
  const busy = tab("busy", MAIN, [pane("x"), pane("y", { running: true })]);
  const held = tab("held", MAIN, [pane("z", { controlledElsewhere: true })]);
  const listed = workspace([idle, busy, held]);

  it("closes an idle Tab at once and asks when a command runs or another device controls a Pane", () => {
    expect(closeTabStep(listed, idle)).toBe("close");
    expect(closeTabStep(listed, busy)).toBe("ask");
    expect(closeTabStep(listed, held)).toBe("ask");
  });

  it("asks to Kill Workspace for the last Tab", () => {
    expect(closeTabStep(workspace([idle]), idle)).toBe("kill");
  });

  it("asks before closing a Pane that runs a command, and treats a Tab's last Pane as the Tab", () => {
    expect(closePaneStep(listed, busy, busy.panes[0])).toBe("close");
    expect(closePaneStep(listed, busy, busy.panes[1])).toBe("ask");
    expect(closePaneStep(workspace([held]), held, held.panes[0])).toBe("kill");
  });
});

describe("the Tabs a grid state remembers", () => {
  it("forgets the Tabs the Machine no longer lists", () => {
    const before = state({ used: ["t3", "t1", "t2"] });

    expect(listedState(before, [tab("t1", MAIN), tab("t2", MAIN)]).used).toEqual(["t1", "t2"]);
  });

  it("keeps the Tab New Tab opened until the Machine lists it", () => {
    const before = state({ used: ["new", "t1"], expecting: "new" });

    expect(listedState(before, [tab("t1", MAIN)])).toBe(before);
  });

  it("is the same state when every Tab is still listed", () => {
    const before = state({ used: ["t1"] });

    expect(listedState(before, [tab("t1", MAIN), tab("t2", FIX)])).toBe(before);
  });
});

describe("a Tab a link shows", () => {
  const a = tab("a", MAIN);
  const b = tab("b", FIX);
  const listed = workspace([a, b, tab("c", MAIN)]);

  it("shows its Worktree's Tabs, over the Tab used last", () => {
    const next = revealed(listed, state({ used: ["a"] }), b);

    expect(gridView(listed, next).active?.name).toBe("fix");
    expect(next.used[0]).toBe("b");
  });

  it("shows its Worktree over the one the person picked", () => {
    const next = revealed(listed, pick(state({ used: ["a"] }), MAIN), b);

    expect(ids(gridView(listed, next).tabs)).toEqual(["b"]);
  });

  it("shows its Worktree over one picked whose Tab is on its way", () => {
    const next = revealed(listed, state({ picked: PAIRING, expecting: "new" }), a);

    expect(ids(gridView(listed, next).tabs)).toEqual(["a", "c"]);
  });

  it("picks nothing where its Worktree shows already, or outside a repository", () => {
    expect(revealed(listed, state({ used: ["c"] }), a).picks).toBe(0);
    const plain = workspace([tab("a", null), tab("b", null)], false);
    expect(revealed(plain, state({}), plain.tabs[1])).toEqual(state({ used: ["b"] }));
  });

  it("changes nothing for the Tab used last in the Worktree that shows", () => {
    const now = state({ used: ["b", "a"] });

    expect(revealed(listed, now, b)).toBe(now);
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

  it("has no time before the Machine's answer, and none once nothing is expected", () => {
    const pending = { ...NO_GRID_STATE, expecting: "" };

    expect(unexpired(pending, Number.MAX_SAFE_INTEGER)).toBe(pending);
    expect(expectingNone(answered)).toMatchObject({ expecting: null, until: null });
    expect(expectingNone(NO_GRID_STATE)).toBe(NO_GRID_STATE);
  });
});
