import { describe, expect, it } from "vitest";

import type { WorkspaceRow } from "@/features/home/model";
import type { RowAlerts } from "@/features/home/row-alerts";
import type { Pane, Tab, Workspace } from "@/shared/machines/model";

import { killState } from "./kill-state";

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

function row(listed: Workspace): WorkspaceRow {
  return {
    key: "mac/w",
    machineId: "mac",
    machineName: "Mac",
    workspace: listed,
    connection: "connected",
  };
}

const last: Tab = { id: "t", name: "cargo", worktree: null, panes: [pane("p", "1")] };
const shown = workspace([last]);

function asking(at: Workspace): Pick<RowAlerts, "alert" | "underway" | "failure"> {
  return { alert: { kind: "kill", row: row(at) }, underway: new Map(), failure: null };
}

describe("killState", () => {
  it("asks while the Workspace is as the alert showed it", () => {
    expect(killState(asking(shown), row(workspace([last])), true)).toBe("asking");
  });

  it("is stale once a Tab arrives", () => {
    const added: Tab = { id: "t2", name: "zsh", worktree: null, panes: [pane("p2")] };
    expect(killState(asking(shown), row(workspace([last, added])), true)).toBe("stale");
  });

  it("is stale once a Pane changes", () => {
    const changed: Tab = { ...last, panes: [pane("p", "2")] };
    expect(killState(asking(shown), row(workspace([changed])), true)).toBe("stale");
  });

  it("is stale once the Machine's revision changes", () => {
    expect(killState(asking(shown), row(workspace([last], "2")), true)).toBe("stale");
  });

  it("is stale once the Machine disconnects", () => {
    expect(killState(asking(shown), row(shown), false)).toBe("stale");
  });

  it("follows the Kill once it is sent, and a refusal", () => {
    const none = { alert: null, failure: null };
    expect(killState({ ...none, underway: new Map([["mac/w", "kill"]]) }, row(shown), true)).toBe(
      "underway",
    );
    expect(
      killState(
        { alert: null, underway: new Map(), failure: { command: "kill", row: row(shown) } },
        row(shown),
        true,
      ),
    ).toBe("refused");
    expect(killState({ ...none, underway: new Map() }, row(shown), true)).toBe("none");
    expect(killState(asking(shown), null, true)).toBe("none");
  });

  it("leaves another Workspace's alert alone", () => {
    const other = {
      ...asking(shown),
      alert: { kind: "kill" as const, row: { ...row(shown), key: "mac/x" } },
    };
    expect(killState(other, row(shown), false)).toBe("none");
  });
});
