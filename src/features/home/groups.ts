import type { WorkspaceRow } from "./model";

/** Workspaces listed together under the name of their Group. */
export type GroupEntry = {
  kind: "group";
  /** The Group's id, which also keys whether it is collapsed on this device. */
  id: string;
  name: string;
  /** In the order the list keeps them. */
  rows: readonly WorkspaceRow[];
};

/** One line of Home or the Workspaces sheet: a Workspace on its own, or a Group of them. */
export type ListEntry = { kind: "workspace"; row: WorkspaceRow } | GroupEntry;

/**
 * `rows` as Home and the Workspaces sheet list them: each Group in place of its first member, with
 * every member, from any Machine, under it. A Group named differently on two Machines takes the
 * name set last.
 */
export function listEntries(rows: readonly WorkspaceRow[]): readonly ListEntry[] {
  const entries: ListEntry[] = [];
  const groups = new Map<string, { entry: GroupEntry; namedAt: number }>();
  for (const row of rows) {
    const group = row.workspace.group;
    if (group === null) {
      entries.push({ kind: "workspace", row });
      continue;
    }
    const known = groups.get(group.id);
    if (known === undefined) {
      const entry: GroupEntry = { kind: "group", id: group.id, name: group.name, rows: [row] };
      groups.set(group.id, { entry, namedAt: group.namedAt });
      entries.push(entry);
      continue;
    }
    known.entry.rows = [...known.entry.rows, row];
    if (
      group.namedAt > known.namedAt ||
      (group.namedAt === known.namedAt && group.name > known.entry.name)
    ) {
      known.entry.name = group.name;
      known.namedAt = group.namedAt;
    }
  }
  return entries;
}

/** The Workspaces of `entries` in the order they are listed, each Group's members in its place. */
export function listedRows(entries: readonly ListEntry[]): readonly WorkspaceRow[] {
  return entries.flatMap((entry) => (entry.kind === "group" ? entry.rows : [entry.row]));
}
