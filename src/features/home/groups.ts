import type { WorkspaceGroup } from "@/shared/machines/model";

import type { WorkspaceRow } from "./model";

/**
 * A Workspace Group as this device presents it: every listed Workspace that carries its id, on
 * any Machine, in list order.
 */
export type GroupRow = {
  /** `group:` and the Group's id. */
  key: string;
  id: string;
  /** The newest name its members carry. */
  name: string;
  rows: readonly WorkspaceRow[];
};

/** What a list of Workspaces shows: a Workspace in no Group, or a Group of them. */
export type ListItem =
  | { kind: "workspace"; row: WorkspaceRow }
  | { kind: "group"; group: GroupRow };

/**
 * `rows` with each Group's members together under it. A Group sits where its first member is, and
 * its members follow in their own order.
 */
export function grouped(rows: readonly WorkspaceRow[]): readonly ListItem[] {
  const members = new Map<string, WorkspaceRow[]>();
  for (const row of rows) {
    const { group } = row.workspace;
    if (group === null) continue;
    const listed = members.get(group.id);
    if (listed === undefined) members.set(group.id, [row]);
    else listed.push(row);
  }
  const items: ListItem[] = [];
  for (const row of rows) {
    const { group } = row.workspace;
    if (group === null) {
      items.push({ kind: "workspace", row });
      continue;
    }
    const listed = members.get(group.id);
    // The Group goes in at its first member; the others are in it already.
    if (listed?.[0] !== row) continue;
    items.push({
      kind: "group",
      group: { key: `group:${group.id}`, id: group.id, name: newestName(listed), rows: listed },
    });
  }
  return items;
}

/** The name each Group among `rows` shows, by its id. */
export function groupNames(rows: readonly WorkspaceRow[]): ReadonlyMap<string, string> {
  return new Map(
    grouped(rows).flatMap((item) =>
      item.kind === "group" ? [[item.group.id, item.group.name] as const] : [],
    ),
  );
}

/** `rows` in the order a grouped list shows them, every Group expanded. */
export function inGroupOrder(rows: readonly WorkspaceRow[]): readonly WorkspaceRow[] {
  return grouped(rows).flatMap((item) => (item.kind === "group" ? item.group.rows : [item.row]));
}

/**
 * The name set last among `rows`, which carry one Group. At the same time the lexically larger
 * name counts as newer, as every Core and client settles on it.
 */
function newestName(rows: readonly WorkspaceRow[]): string {
  const groups = rows.flatMap(({ workspace }) =>
    workspace.group === null ? [] : [workspace.group],
  );
  return groups.reduce((newest: WorkspaceGroup, group) =>
    group.namedAt > newest.namedAt || (group.namedAt === newest.namedAt && group.name > newest.name)
      ? group
      : newest,
  ).name;
}
