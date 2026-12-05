import { useSyncExternalStore } from "react";

import type { RemovalAlert, RemoveWorktree } from "./use-remove-worktree";

type Failed = Extract<RemovalAlert, { kind: "failed" }>;

/** Home's alert for a refusal handed to it. Only OK closes it: Home can't try anything again. */
export type LeftRemoval = RemoveWorktree & {
  /**
   * Counts the refusals handed to Home, the one shown included. Two in a row differ, so iOS can
   * show the next on an alert of its own: one alert would stay closed for it.
   */
  order: number;
};

/**
 * The refusals of Remove Worktree whose Workspace screen went first, oldest first. The Machine
 * kills the Workspaces in a Worktree before Git removes it, so Git can still refuse once the
 * Workspace that asked has left for Home. Home says why instead.
 */
let left: readonly { alert: Failed; order: number }[] = [];
let handed = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** Hands `alert` to Home, the Workspace screen that showed it being gone. */
export function leaveRemoval(alert: Failed) {
  handed += 1;
  left = [...left, { alert, order: handed }];
  changed();
}

/** The oldest refusal handed to Home, as the removal alerts show it. */
export function useLeftRemoval(): LeftRemoval {
  const all = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => left,
  );
  const first = all[0];
  return {
    alert: first?.alert ?? null,
    order: first?.order ?? 0,
    start: undefined,
    confirm: undefined,
    dismiss: () => {
      left = left.filter((each) => each !== first);
      changed();
    },
  };
}
