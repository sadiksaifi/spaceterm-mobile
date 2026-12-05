import type {
  ConnectionState,
  MachineRef,
  MachinesSnapshot,
  UnreachableState,
  Workspace,
} from "@/shared/machines/model";

import { groupNames, grouped, type ListItem } from "./groups";

export type WorkspaceRow = {
  key: string;
  machineId: string;
  machineName: string;
  workspace: Workspace;
  /** `connected` rows show the directory; the others show the state and are dimmed. */
  connection: ConnectionState;
};

export type HomeView =
  | { kind: "loading" }
  | { kind: "no-machines" }
  | {
      kind: "unreachable";
      state: UnreachableState;
      /** The one Machine to name, or `null` when several Machines are paired. */
      machine: MachineRef | null;
    }
  | { kind: "no-workspaces"; canCreateWorkspace: true }
  /** Each Group's Workspaces under it, or, while searching, every match on its own. */
  | { kind: "workspaces"; items: readonly ListItem[]; canCreateWorkspace: boolean }
  | { kind: "no-results"; query: string; canCreateWorkspace: boolean };

/** The views that offer search and New Workspace. */
export type SearchableHomeView = Extract<HomeView, { canCreateWorkspace: boolean }>;

/** The order in which a screen with nothing to list picks the state it shows. */
const UNREACHABLE_PRIORITY: readonly UnreachableState[] = [
  "reconnecting",
  "still-not-connected",
  "not-connected",
];

/** Every Workspace this device knows, Machine by Machine in the order they were paired. */
export function workspaceRows({ machines }: MachinesSnapshot): readonly WorkspaceRow[] {
  return machines.flatMap((machine) =>
    (machine.workspaces ?? []).map((workspace): WorkspaceRow => ({
      key: `${machine.id}/${workspace.id}`,
      machineId: machine.id,
      machineName: machine.name,
      workspace,
      connection: machine.connection,
    })),
  );
}

export function homeView(snapshot: MachinesSnapshot, query = ""): HomeView {
  const { machines } = snapshot;
  if (machines.length === 0) return { kind: "no-machines" };

  const anyConnected = machines.some((machine) => machine.connection === "connected");
  const rows = workspaceRows(snapshot);

  if (rows.length === 0 && !anyConnected) {
    if (snapshot.starting) return { kind: "loading" };
    const state =
      UNREACHABLE_PRIORITY.find((candidate) =>
        machines.some((machine) => machine.connection === candidate),
      ) ?? "not-connected";
    const machine = machines.length === 1 ? { id: machines[0].id, name: machines[0].name } : null;
    return { kind: "unreachable", state, machine };
  }

  if (query.trim() !== "") {
    const found = searchRows(rows, query);
    if (found.length === 0) {
      return { kind: "no-results", query: query.trim(), canCreateWorkspace: anyConnected };
    }
    const items = found.map((row): ListItem => ({ kind: "workspace", row }));
    return { kind: "workspaces", items, canCreateWorkspace: anyConnected };
  }

  if (rows.length === 0) return { kind: "no-workspaces", canCreateWorkspace: true };
  return { kind: "workspaces", items: grouped(rows), canCreateWorkspace: anyConnected };
}

/**
 * The rows Search for `query` finds, in list order: by a Workspace's name, or by the name its
 * Group row shows.
 */
export function searchRows(rows: readonly WorkspaceRow[], query: string): readonly WorkspaceRow[] {
  const needle = query.trim().toLocaleLowerCase();
  const names = groupNames(rows);
  return rows.filter(({ workspace: { name, group } }) =>
    [name, group === null ? "" : (names.get(group.id) ?? "")].some((each) =>
      each.toLocaleLowerCase().includes(needle),
    ),
  );
}

export function isSearchable(view: HomeView): view is SearchableHomeView {
  return view.kind === "workspaces" || view.kind === "no-workspaces" || view.kind === "no-results";
}
