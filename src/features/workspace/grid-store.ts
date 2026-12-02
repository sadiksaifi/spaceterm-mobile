import { useCallback, useSyncExternalStore } from "react";

import type { MachinesSnapshot } from "@/shared/machines/model";

import { listedState, NO_GRID_STATE, unexpired, type GridState } from "./grid";

/**
 * Each Workspace's grid state, by `machineId/workspaceId`, while the app runs. It outlives the
 * screen, so a Workspace shows the same Worktree when the person comes back to it.
 */
const states = new Map<string, GridState>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * `key`'s grid state now, for a change that waits on the Machine. A Tab expected past its time is
 * let go of as the state is read, so a Workspace shown again after that never waits for it anew.
 */
export function readGridState(key: string): GridState {
  const state = states.get(key) ?? NO_GRID_STATE;
  const now = unexpired(state, Date.now());
  if (now !== state) states.set(key, now);
  return now;
}

/** Changes `key`'s grid state from outside its screen, as New Worktree does once it opens a Tab. */
export function changeGridState(key: string, change: (state: GridState) => GridState) {
  // Against what is stored: a Tab let go of here, past its time, is a change to tell of too.
  const before = states.get(key) ?? NO_GRID_STATE;
  const after = change(unexpired(before, Date.now()));
  if (after === before) return;
  states.set(key, after);
  listeners.forEach((listener) => listener());
}

/**
 * Lets go of what a connected Machine's list settles: the state of a Workspace it no longer
 * lists, or of an unpaired Machine, and the Tabs a listed Workspace no longer has. A Machine that
 * is not connected may list them again.
 */
export function pruneGridStates({ starting, machines }: MachinesSnapshot) {
  if (starting) return;
  let pruned = false;
  for (const [key, state] of states) {
    const machine = machines.find((each) => key.startsWith(`${each.id}/`));
    if (machine !== undefined && machine.connection !== "connected") continue;
    const workspace = machine?.workspaces.find((each) => key === `${machine.id}/${each.id}`);
    const next = workspace === undefined ? null : listedState(state, workspace.tabs);
    if (next === state) continue;
    if (next === null) states.delete(key);
    else states.set(key, next);
    pruned = true;
  }
  if (pruned) listeners.forEach((listener) => listener());
}

export function useGridState(
  key: string,
): [GridState, (change: (state: GridState) => GridState) => void] {
  const state = useSyncExternalStore(subscribe, () => readGridState(key));
  const update = useCallback(
    (change: (state: GridState) => GridState) => changeGridState(key, change),
    [key],
  );
  return [state, update];
}
