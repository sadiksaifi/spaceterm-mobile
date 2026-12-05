import { afterEach, describe, expect, it, vi } from "vitest";

import type { Machine, MachinesSnapshot, Tab, Workspace } from "@/shared/machines/model";

import { expectingTab, NO_GRID_STATE, UNLISTED_TAB_FOR } from "./grid";
import { changeGridState, pruneGridStates, readGridState } from "./grid-store";

const tab = (id: string): Tab => ({ id, name: id, panes: [] });

function workspace(id: string, ...tabs: string[]): Workspace {
  return {
    id,
    name: id,
    directory: `~/${id}`,
    terminalSessions: tabs.length,
    tabs: tabs.map(tab),
    worktree: null,
    group: null,
    missing: null,
  };
}

const machine = (id: string, extra: Partial<Machine>): Machine =>
  ({ id, name: id, connection: "connected", workspaces: [], ...extra }) as Machine;

const snapshot = (...machines: Machine[]): MachinesSnapshot => ({ machines, starting: false });

/** A Workspace of its own for each test, with the Tabs `used`. */
let keys = 0;
function remembered(machineId: string, ...used: string[]) {
  const id = `w${(keys += 1)}`;
  const key = `${machineId}/${id}`;
  changeGridState(key, () => ({ ...NO_GRID_STATE, used }));
  return { id, key };
}

describe("what the grid store lets go of", () => {
  it("forgets the Tabs a connected Machine no longer lists", () => {
    const { id, key } = remembered("mac", "t2", "t1");

    pruneGridStates(snapshot(machine("mac", { workspaces: [workspace(id, "t1")] })));

    expect(readGridState(key).used).toEqual(["t1"]);
  });

  it("forgets a Workspace a connected Machine no longer lists, and an unpaired Machine's", () => {
    const killed = remembered("mac", "t1");
    const unpaired = remembered("gone", "t1");

    pruneGridStates(snapshot(machine("mac", { workspaces: [] })));

    expect(readGridState(killed.key)).toBe(NO_GRID_STATE);
    expect(readGridState(unpaired.key)).toBe(NO_GRID_STATE);
  });

  it("keeps everything of a Machine that is not connected, and while Machines load", () => {
    const { id, key } = remembered("mac", "t2", "t1");
    const dropped = machine("mac", { connection: "reconnecting", workspaces: [workspace(id)] });

    pruneGridStates(snapshot(dropped));
    pruneGridStates({ machines: [], starting: true });

    expect(readGridState(key).used).toEqual(["t2", "t1"]);
  });

  it("matches a Machine by its whole id", () => {
    const { id, key } = remembered("mac-2", "t1");
    const other = machine("mac", { workspaces: [] });

    pruneGridStates(snapshot(other, machine("mac-2", { workspaces: [workspace(id, "t1")] })));

    expect(readGridState(key).used).toEqual(["t1"]);
  });
});

describe("a Tab expected past its time", () => {
  afterEach(() => vi.useRealTimers());

  // The Workspace was left before the wait ran out: no screen was there to end it.
  it("is let go of as the state is read, with no Workspace on screen meanwhile", () => {
    vi.useFakeTimers();
    const { key } = remembered("mac", "t1");
    changeGridState(key, (grid) => expectingTab(grid, "new", Date.now()));

    vi.advanceTimersByTime(UNLISTED_TAB_FOR - 1);
    expect(readGridState(key).expecting).toBe("new");

    vi.advanceTimersByTime(60_000);
    expect(readGridState(key)).toMatchObject({ expecting: null, until: null, used: ["t1"] });
  });
});
