import { useCallback, useSyncExternalStore } from "react";

import type { MachinesSnapshot, Workspace } from "@/shared/machines/model";

import type { TabFailure } from "./use-tab-commands";

/**
 * A Workspace's Tab and Pane commands that outlive its screen, which a switch to another Workspace
 * replaces: a command the Machine has not answered still holds back a second one, and its refusal
 * still offers Try Again when the person comes back.
 */
export type CommandState = {
  /** The commands under way, one per target. */
  underway: ReadonlySet<string>;
  /** The Tabs and Panes a close was sent for, until the Machine refuses it or stops listing them. */
  closing: ReadonlySet<string>;
  /** The last refusal, until Try Again or Cancel. */
  failure: TabFailure | null;
  /** When Try Again of `failure` stops being safe, in milliseconds since the epoch; `null`: never. */
  expires: number | null;
};

export const NO_COMMANDS: CommandState = {
  underway: new Set(),
  closing: new Set(),
  failure: null,
  expires: null,
};

/** Each Workspace's commands, by Machine, then Workspace, while the app runs. */
const states = new Map<string, Map<string, CommandState>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const notify = () => listeners.forEach((listener) => listener());

/** A Workspace's commands now, for a command that must not run twice. */
export function readCommands(machineId: string, workspaceId: string): CommandState {
  return states.get(machineId)?.get(workspaceId) ?? NO_COMMANDS;
}

/** Keeps `state`, or lets the Workspace go once it holds nothing. Whether anything changed. */
function keep(machineId: string, workspaceId: string, state: CommandState): boolean {
  const workspaces = states.get(machineId);
  const before = workspaces?.get(workspaceId);
  if (state === before) return false;
  if (state.underway.size > 0 || state.closing.size > 0 || state.failure !== null) {
    if (workspaces === undefined) states.set(machineId, new Map([[workspaceId, state]]));
    else workspaces.set(workspaceId, state);
    return true;
  }
  if (workspaces === undefined || before === undefined) return false;
  workspaces.delete(workspaceId);
  if (workspaces.size === 0) states.delete(machineId);
  return true;
}

export function changeCommands(
  machineId: string,
  workspaceId: string,
  change: (state: CommandState) => CommandState,
) {
  if (keep(machineId, workspaceId, change(readCommands(machineId, workspaceId)))) notify();
}

/**
 * The Machine's answer to command `id`: it is no longer under way, and `failure`, if any, is its
 * refusal until `expires`. A Workspace let go meanwhile, as one killed, takes no late answer.
 */
export function answerCommand(
  machineId: string,
  workspaceId: string,
  id: string,
  failure: TabFailure | null,
  expires: number | null,
) {
  const state = states.get(machineId)?.get(workspaceId);
  if (state === undefined) return;
  const underway = toggled(state.underway, id, false);
  const next = failure === null ? { ...state, underway } : { ...state, underway, failure, expires };
  if (keep(machineId, workspaceId, next)) notify();
}

/** Whether Try Again of a Workspace's refusal is no longer safe at `now`. */
export const expired = (state: CommandState, now: number) =>
  state.expires !== null && now >= state.expires;

/**
 * Lets go of what each connected Machine's Workspaces no longer need: a close of a Tab or Pane
 * the Machine stopped listing, a refusal with nothing left to try again, and every Workspace the
 * Machine stopped listing or that is no longer paired. A Machine that is not connected keeps all
 * of its own, as its list may be out of date.
 */
export function pruneCommands({ starting, machines }: MachinesSnapshot, now: number) {
  if (starting) return;
  let changed = false;
  // Deleting from a Map while iterating it is safe: deleted entries are skipped.
  for (const [machineId, workspaces] of states) {
    const machine = machines.find((each) => each.id === machineId);
    if (machine !== undefined && machine.connection !== "connected") continue;
    for (const [workspaceId, state] of workspaces) {
      const workspace = machine?.workspaces.find((each) => each.id === workspaceId);
      const next = workspace === undefined ? NO_COMMANDS : settled(state, workspace, now);
      if (keep(machineId, workspaceId, next)) changed = true;
    }
  }
  if (changed) notify();
}

/** `state` without the closes and the refusal `workspace`, as listed now, settles; else itself. */
function settled(state: CommandState, workspace: Workspace, now: number): CommandState {
  const listed = new Set(workspace.tabs.flatMap((tab) => [tab.id, ...tab.panes.map((p) => p.id)]));
  const closing = [...state.closing].filter((id) => listed.has(id));
  const keepsFailure =
    state.failure !== null && !expired(state, now) && failureListed(workspace, state.failure);
  if (closing.length === state.closing.size && keepsFailure === (state.failure !== null))
    return state;
  return {
    ...state,
    closing: new Set(closing),
    failure: keepsFailure ? state.failure : null,
    expires: keepsFailure ? state.expires : null,
  };
}

/** A refusal for a Tab or Pane that has gone offers nothing to try again. */
export function failureListed(workspace: Workspace, failure: TabFailure): boolean {
  if (failure.command === "new-tab" || failure.command === "switch") {
    const { worktree } = failure;
    // A Tab for a Worktree that is gone would open in another, so its failure goes too.
    return (
      worktree === null ||
      (workspace.repository?.worktrees.some((each) => each.path === worktree.path) ?? false)
    );
  }
  if (!("tab" in failure)) return true;
  const tab = workspace.tabs.find((each) => each.id === failure.tab.id);
  if (tab === undefined) return false;
  // A split whose Pane is gone has nothing to split; if it ran, its Pane is listed already.
  if (failure.command === "new-pane")
    return tab.panes.some((each) => each.id === failure.source.id);
  return failure.command !== "close-pane" || tab.panes.some((each) => each.id === failure.pane.id);
}

export function useCommands(
  machineId: string,
  workspaceId: string,
): [CommandState, (change: (state: CommandState) => CommandState) => void] {
  const state = useSyncExternalStore(subscribe, () => readCommands(machineId, workspaceId));
  const update = useCallback(
    (change: (state: CommandState) => CommandState) =>
      changeCommands(machineId, workspaceId, change),
    [machineId, workspaceId],
  );
  return [state, update];
}

/** `set` with `id` in it, or out of it. */
export function toggled(set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  if (set.has(id) === on) return set;
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}
