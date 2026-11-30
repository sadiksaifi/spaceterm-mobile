import { useCallback, useSyncExternalStore } from "react";

import type { MachinesSnapshot, Workspace } from "@/shared/machines/model";

import type { TabFailure } from "./use-tab-commands";

/**
 * A Workspace's Tab and Pane commands that outlive its screen, which a switch to another Workspace
 * replaces: a command the Machine has not answered still holds back a second one, and its refusal
 * still offers Try Again when the person comes back. A refusal past its `expires` goes when it is
 * next read or the store next changes, shown or not.
 */
export type CommandState = {
  /** The commands under way, one per target. */
  underway: ReadonlySet<string>;
  /** The Tabs and Panes a close was sent for, until the Machine refuses it or stops listing them. */
  closing: ReadonlySet<string>;
  /**
   * The last refusal, until Try Again, Cancel, or `expires`. It is kept while what it names is not
   * listed, as a list can leave things out for a while; the screen offers no Try Again meanwhile.
   */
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
  const state = states.get(machineId)?.get(workspaceId);
  if (state === undefined || !expired(state, Date.now())) return state ?? NO_COMMANDS;
  // Read during a render, so whoever else shows it hears after the render.
  keep(machineId, workspaceId, withoutFailure(state));
  queueMicrotask(notify);
  return readCommands(machineId, workspaceId);
}

/** Lets go of every refusal past its time. Whether any went. */
function expire(now: number): boolean {
  let changed = false;
  // Deleting from a Map while iterating it is safe: deleted entries are skipped.
  for (const [machineId, workspaces] of states)
    for (const [workspaceId, state] of workspaces)
      if (expired(state, now) && keep(machineId, workspaceId, withoutFailure(state)))
        changed = true;
  return changed;
}

/** Lets go of every refusal past its time, for a screen that shows one when it is due. */
export function expireCommands() {
  if (expire(Date.now())) notify();
}

const withoutFailure = (state: CommandState): CommandState => ({
  ...state,
  failure: null,
  expires: null,
});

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
  const expiredAny = expire(Date.now());
  if (keep(machineId, workspaceId, change(readCommands(machineId, workspaceId))) || expiredAny)
    notify();
}

/**
 * The Machine's answer to command `id`: it is no longer under way, and `failure`, if any, is its
 * refusal until `expires`, even when the list no longer names what it was for. A Workspace let go
 * meanwhile, as one killed, takes no late answer.
 */
export function answerCommand(
  machineId: string,
  workspaceId: string,
  id: string,
  failure: TabFailure | null,
  expires: number | null,
) {
  let changed = expire(Date.now());
  const state = states.get(machineId)?.get(workspaceId);
  if (state !== undefined) {
    const underway = toggled(state.underway, id, false);
    const next =
      failure === null ? { ...state, underway } : { ...state, underway, failure, expires };
    if (keep(machineId, workspaceId, next)) changed = true;
  }
  if (changed) notify();
}

/** Whether Try Again of a Workspace's refusal is no longer safe at `now`. */
const expired = (state: CommandState, now: number) =>
  state.expires !== null && now >= state.expires;

/**
 * Lets go of what each connected Machine's list settles: a close of a Tab or Pane it stopped
 * listing, every Workspace it stopped listing or that is no longer paired, and refusals past their
 * time. A Machine that is not connected keeps all of its own, as its list may be out of date.
 */
export function pruneCommands({ starting, machines }: MachinesSnapshot, now: number) {
  if (starting) return;
  let changed = expire(now);
  for (const [machineId, workspaces] of states) {
    const machine = machines.find((each) => each.id === machineId);
    if (machine !== undefined && machine.connection !== "connected") continue;
    for (const [workspaceId, state] of workspaces) {
      const workspace = machine?.workspaces.find((each) => each.id === workspaceId);
      const next = workspace === undefined ? NO_COMMANDS : withListedCloses(state, workspace);
      if (keep(machineId, workspaceId, next)) changed = true;
    }
  }
  if (changed) notify();
}

/** `state` without a close of what `workspace` no longer lists; else itself. */
function withListedCloses(state: CommandState, workspace: Workspace): CommandState {
  const listed = new Set(workspace.tabs.flatMap((tab) => [tab.id, ...tab.panes.map((p) => p.id)]));
  const closing = [...state.closing].filter((id) => listed.has(id));
  return closing.length === state.closing.size ? state : { ...state, closing: new Set(closing) };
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
