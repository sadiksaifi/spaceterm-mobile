import { describe, expect, it } from "vitest";

import type { WorkspaceRow } from "@/features/home/model";
import type { RowAlerts } from "@/features/home/row-alerts";
import type { Pane, Tab, Workspace } from "@/shared/machines/model";

import { killState, staleKill } from "./kill-state";

function pane(id: string, revision?: string): Pane {
  return {
    id,
    name: id,
    source: null,
    side: "right",
    running: true,
    controlledElsewhere: false,
    revision,
  };
}

function workspace(tabs: Tab[], revision = "1"): Workspace {
  return {
    id: "w",
    name: "api",
    directory: "~/srv/api",
    terminalSessions: tabs.reduce((sum, tab) => sum + tab.panes.length, 0),
    revision,
    tabs,
    repository: null,
  };
}

function row(
  listed: Workspace,
  connection: WorkspaceRow["connection"] = "connected",
): WorkspaceRow {
  return {
    key: `mac/${listed.id}`,
    machineId: "mac",
    machineName: "Mac",
    workspace: listed,
    connection,
  };
}

const last: Tab = { id: "t", name: "cargo", worktree: null, panes: [pane("p", "1")] };
const shown = workspace([last]);
const killAlert = (at: Workspace) => ({ kind: "kill" as const, row: row(at) });

function asking(at: Workspace): Pick<RowAlerts, "alert" | "underway" | "failure"> {
  return { alert: killAlert(at), underway: new Map(), failure: null };
}

describe("staleKill", () => {
  it("is not stale while the Workspace is as the alert showed it", () => {
    expect(staleKill(killAlert(shown), [row(workspace([last]))])).toBe(false);
  });

  it("is stale once a Tab arrives", () => {
    const added: Tab = { id: "t2", name: "zsh", worktree: null, panes: [pane("p2")] };
    expect(staleKill(killAlert(shown), [row(workspace([last, added]))])).toBe(true);
  });

  it("is stale once a Pane changes", () => {
    const changed: Tab = { ...last, panes: [pane("p", "2")] };
    expect(staleKill(killAlert(shown), [row(workspace([changed]))])).toBe(true);
  });

  it("is stale once the Workspace is renamed", () => {
    expect(staleKill(killAlert(shown), [row({ ...shown, name: "web" })])).toBe(true);
  });

  it("is stale once the Machine disconnects or stops listing the Workspace", () => {
    expect(staleKill(killAlert(shown), [row(shown, "not-connected")])).toBe(true);
    expect(staleKill(killAlert(shown), [])).toBe(true);
  });

  it("stays open when Tabs are reordered on another device", () => {
    const other: Tab = { id: "t2", name: "zsh", worktree: null, panes: [pane("p2", "1")] };
    const before = workspace([last, other], "1");
    // Moving a Tab changes the Workspace's revision and the Tabs' order, not what Kill ends.
    const moved = workspace([other, last], "2");
    expect(staleKill(killAlert(before), [row(moved)])).toBe(false);
  });

  it("checks the Workspace the alert names, not the one the screen shows", () => {
    const b = { ...workspace([last]), id: "b", name: "web" };
    const rows = [row(shown), row(b, "not-connected")];
    expect(staleKill(killAlert(b), rows)).toBe(true);
    expect(staleKill(killAlert(b), [row(shown), row(b)])).toBe(false);
  });

  it("ignores other alerts", () => {
    expect(staleKill(null, [])).toBe(false);
    expect(staleKill({ kind: "rename", row: row(shown) }, [])).toBe(false);
  });
});

describe("killState", () => {
  it("asks while its alert is open and not stale", () => {
    expect(killState(asking(shown), row(shown), false)).toBe("asking");
    expect(killState(asking(shown), row(shown), true)).toBe("none");
  });

  it("follows the Kill once it is sent, and a refusal", () => {
    const none = { alert: null, failure: null };
    expect(killState({ ...none, underway: new Map([["mac/w", "kill"]]) }, row(shown), false)).toBe(
      "underway",
    );
    expect(
      killState(
        { alert: null, underway: new Map(), failure: { command: "kill", row: row(shown) } },
        row(shown),
        false,
      ),
    ).toBe("refused");
    expect(killState({ ...none, underway: new Map() }, row(shown), false)).toBe("none");
    expect(killState(asking(shown), null, false)).toBe("none");
  });

  it("leaves another Workspace's alert to that Workspace", () => {
    const other = { ...asking(shown), alert: killAlert({ ...shown, id: "x" }) };
    expect(killState(other, row(shown), false)).toBe("none");
  });
});
