import { describe, expect, it } from "vitest";

import type { MachinesSnapshot, Pane, Tab, Workspace } from "@/shared/machines/model";

import { restoredPane, takeAction, workspaceHref } from "./entry";
import { changeGridState } from "./grid-store";

describe("workspaceHref", () => {
  it("links the Workspace's canvas", () => {
    expect(workspaceHref("mac", "w1")).toEqual({
      pathname: "/workspace/[machineId]/[workspaceId]",
      params: { machineId: "mac", workspaceId: "w1" },
    });
  });

  it("runs an asked action once, and none it was not asked for", () => {
    workspaceHref("mac", "w1", { action: "new-tab" });

    expect(takeAction("mac/w1")).toBe("new-tab");
    expect(takeAction("mac/w1")).toBeNull();
  });

  it("carries the Worktree a pick from another Workspace asked for", () => {
    workspaceHref("mac", "w2", { action: { kind: "pick-worktree", path: "/srv/api-fix" } });

    expect(takeAction("mac/w2")).toEqual({ kind: "pick-worktree", path: "/srv/api-fix" });
  });

  it("drops an earlier action when the Workspace opens without one", () => {
    workspaceHref("mac", "w1", { action: "new-tab" });
    workspaceHref("mac", "w1");

    expect(takeAction("mac/w1")).toBeNull();
  });
});

describe("the Workspace's link, as it was left", () => {
  it("opens the zoomed Pane's screen over the canvas", () => {
    expect(workspaceHref("mac", "w1", { pane: "p2" })).toEqual({
      pathname: "/workspace/[machineId]/[workspaceId]/pane/[paneId]",
      params: { machineId: "mac", workspaceId: "w1", paneId: "p2", enter: "none" },
    });
  });

  it("opens the canvas for an action, which changes what shows", () => {
    expect(workspaceHref("mac", "w1", { pane: "p2", action: "new-tab" })).toEqual({
      pathname: "/workspace/[machineId]/[workspaceId]",
      params: { machineId: "mac", workspaceId: "w1" },
    });
    takeAction("mac/w1");
  });
});

describe("restoredPane", () => {
  const pane = (id: string): Pane => ({
    id,
    name: id,
    source: null,
    side: "right",
    running: false,
    controlledElsewhere: false,
  });
  const tab = (id: string, worktree: string | null, ...panes: string[]): Tab => ({
    id,
    name: id,
    worktree,
    panes: panes.map(pane),
  });
  const listing = (tabs: Tab[], worktrees: string[] = []): MachinesSnapshot => {
    const workspace: Workspace = {
      id: "w",
      name: "w",
      directory: "~/w",
      terminalSessions: tabs.length,
      tabs,
      repository:
        worktrees.length === 0
          ? null
          : { root: worktrees[0], worktrees: worktrees.map((path) => ({ path, name: path })) },
    };
    const machine = { id: "mac", name: "mac", connection: "connected", workspaces: [workspace] };
    return { starting: false, machines: [machine as MachinesSnapshot["machines"][number]] };
  };

  it("is the saved Tab's zoomed Pane while that Tab lists it beside another", () => {
    const listed = listing([tab("t1", null, "a", "b"), tab("t2", null, "c", "d")]);
    expect(restoredPane(listed, "mac", "w", { tab: "t2", zoom: { t2: "d" } })).toBe("d");
  });

  it("falls back as the Workspace does: a gone Tab to the first, a gone Pane to the canvas", () => {
    const listed = listing([tab("t1", null, "a", "b")]);
    expect(restoredPane(listed, "mac", "w", { tab: "gone", zoom: { t1: "b" } })).toBe("b");
    expect(restoredPane(listed, "mac", "w", { tab: "t1", zoom: { t1: "gone" } })).toBeNull();
  });

  it("opens the canvas of a Tab left with one Pane, or a Workspace not listed", () => {
    expect(
      restoredPane(listing([tab("t1", null, "a")]), "mac", "w", { tab: "t1", zoom: { t1: "a" } }),
    ).toBeNull();
    expect(restoredPane(listing([]), "mac", "other", { tab: "t1", zoom: { t1: "a" } })).toBeNull();
  });

  it("looks among the Tabs of the Worktree picked this run", () => {
    const listed = listing(
      [tab("t1", "/main", "a", "b"), tab("t2", "/fix", "c", "d")],
      ["/main", "/fix"],
    );
    const saved = { tab: "t1", zoom: { t1: "b", t2: "d" } };
    changeGridState("mac/w", (state) => ({ ...state, picked: "/fix" }));
    // The saved Tab is the main Worktree's, so the picked Worktree's first Tab shows.
    expect(restoredPane(listed, "mac", "w", saved)).toBe("d");
  });
});
