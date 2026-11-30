import { useCallback, useSyncExternalStore } from "react";

import type { TabFailure } from "./use-tab-commands";

/**
 * A Workspace's Tab and Pane commands that outlive its screen, which a switch to another Workspace
 * replaces: a command the Machine has not answered still holds back a second one, and its refusal
 * still offers Try Again when the person comes back.
 */
export type CommandState = {
  /** The commands under way, one per target. */
  underway: ReadonlySet<string>;
  /** The Tabs and Panes a close was sent for, until the Machine refuses it. */
  closing: ReadonlySet<string>;
  /** The last refusal, until Try Again or Cancel. */
  failure: TabFailure | null;
};

export const NO_COMMANDS: CommandState = { underway: new Set(), closing: new Set(), failure: null };

/** Each Workspace's commands, by `machineId/workspaceId`, while the app runs. */
const states = new Map<string, CommandState>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `key`'s commands now, for a command that must not run twice. */
export function readCommands(key: string): CommandState {
  return states.get(key) ?? NO_COMMANDS;
}

export function changeCommands(key: string, change: (state: CommandState) => CommandState) {
  const before = readCommands(key);
  const after = change(before);
  if (after === before) return;
  states.set(key, after);
  listeners.forEach((listener) => listener());
}

export function useCommands(
  key: string,
): [CommandState, (change: (state: CommandState) => CommandState) => void] {
  const state = useSyncExternalStore(subscribe, () => readCommands(key));
  const update = useCallback(
    (change: (state: CommandState) => CommandState) => changeCommands(key, change),
    [key],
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
