import { describe, expect, it } from "vitest";

import type { WorkspaceGroup } from "@/shared/machines/model";

import { grouped, inGroupOrder, type ListItem } from "./groups";
import type { WorkspaceRow } from "./model";

function row(id: string, group: WorkspaceGroup | null = null, machineId = "mac"): WorkspaceRow {
  return {
    key: `${machineId}/${id}`,
    machineId,
    machineName: machineId,
    connection: "connected",
    workspace: {
      id,
      name: id,
      directory: `~/${id}`,
      terminalSessions: 1,
      tabs: [],
      repository: null,
      group,
    },
  };
}

const apps = (name = "apps", namedAt = 0): WorkspaceGroup => ({ id: "g1", name, namedAt });

/** Each item as its Workspace's id, or a Group's name with its Workspaces' ids. */
const shape = (items: readonly ListItem[]) =>
  items.map((item) =>
    item.kind === "workspace"
      ? item.row.workspace.id
      : { [item.group.name]: item.group.rows.map((each) => each.workspace.id) },
  );

describe("grouped", () => {
  it("lists a Workspace in no Group as itself", () => {
    expect(shape(grouped([row("a"), row("b")]))).toEqual(["a", "b"]);
  });

  it("puts a Group where its first Workspace is, with its Workspaces in their order", () => {
    const rows = [row("a"), row("b", apps()), row("c"), row("d", apps())];

    expect(shape(grouped(rows))).toEqual(["a", { apps: ["b", "d"] }, "c"]);
  });

  it("gathers a Group's Workspaces from every Machine, and keys it by its id", () => {
    const items = grouped([row("a", apps(), "mac"), row("b", apps(), "mini")]);

    expect(items).toMatchObject([{ kind: "group", group: { key: "group:g1", id: "g1" } }]);
    expect(shape(items)).toEqual([{ apps: ["a", "b"] }]);
  });

  it("keeps Groups apart by id, though they share a name", () => {
    const other = { id: "g2", name: "apps", namedAt: 0 };

    expect(shape(grouped([row("a", apps()), row("b", other)]))).toEqual([
      { apps: ["a"] },
      { apps: ["b"] },
    ]);
  });

  it("names a Group by the name its Workspaces carry that was set last", () => {
    const rows = [row("a", apps("old", 1)), row("b", apps("new", 2)), row("c", apps("older", 0))];

    expect(shape(grouped(rows))).toEqual([{ new: ["a", "b", "c"] }]);
  });

  it("settles names set at the same time on the lexically larger one, in any order", () => {
    const forward = grouped([row("a", apps("alpha", 1)), row("b", apps("beta", 1))]);
    const backward = grouped([row("b", apps("beta", 1)), row("a", apps("alpha", 1))]);

    expect(forward[0]).toMatchObject({ group: { name: "beta" } });
    expect(backward[0]).toMatchObject({ group: { name: "beta" } });
  });
});

describe("inGroupOrder", () => {
  it("lists the Workspaces as a grouped list shows them, every Group expanded", () => {
    const rows = [row("a", apps()), row("b"), row("c", apps())];

    expect(inGroupOrder(rows).map((each) => each.workspace.id)).toEqual(["a", "c", "b"]);
  });
});
