import { describe, expect, it } from "vitest";

import type { Group, Workspace } from "@/shared/machines/model";

import { listEntries } from "./groups";
import type { WorkspaceRow } from "./model";

function row(machineId: string, id: string, group: Group | null = null): WorkspaceRow {
  const workspace: Workspace = {
    id,
    name: id,
    directory: `~/${id}`,
    terminalSessions: 1,
    tabs: [],
    worktree: null,
    group,
    missing: null,
  };
  return {
    key: `${machineId}/${id}`,
    machineId,
    machineName: machineId,
    workspace,
    connection: "connected",
  };
}

const shape = (rows: readonly WorkspaceRow[]) =>
  listEntries(rows).map((entry) =>
    entry.kind === "workspace"
      ? entry.row.key
      : { group: entry.name, rows: entry.rows.map((each) => each.key) },
  );

describe("listEntries", () => {
  it("lists Workspaces without a Group as they are", () => {
    expect(shape([row("mac", "a"), row("mac", "b")])).toEqual(["mac/a", "mac/b"]);
  });

  it("puts a Group in place of its first member, with every member under it", () => {
    const api: Group = { id: "g", name: "api", namedAt: 1 };
    const rows = [row("mac", "a"), row("mac", "api", api), row("mac", "b"), row("mac", "fix", api)];

    expect(shape(rows)).toEqual(["mac/a", { group: "api", rows: ["mac/api", "mac/fix"] }, "mac/b"]);
  });

  it("gathers a Group across Machines under the name set last", () => {
    const rows = [
      row("mac", "api", { id: "g", name: "api", namedAt: 1 }),
      row("server", "api", { id: "g", name: "backend", namedAt: 5 }),
      row("laptop", "api", { id: "g", name: "older", namedAt: 3 }),
    ];

    expect(shape(rows)).toEqual([
      { group: "backend", rows: ["mac/api", "server/api", "laptop/api"] },
    ]);
  });
});
