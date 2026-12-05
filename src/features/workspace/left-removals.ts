import { useSyncExternalStore } from "react";

import type { RemovalAlert, RemoveWorktree } from "./use-remove-worktree";

type Failed = Extract<RemovalAlert, { kind: "failed" }>;

/**
 * The refusals of Remove Worktree whose Workspace went first, oldest first. The Machine kills the
 * Workspaces in a Worktree before Git removes it, so Git can still refuse once the Workspace that
 * asked has left for Home. Home says why instead.
 */
let left: readonly Failed[] = [];
const listeners = new Set<() => void>();

/**
 * Hands `alert` to Home, the Workspace that showed it being gone. A remove the Machine didn't
 * answer can't be tried again from there: the Workspaces it killed say the Machine got that far.
 */
export function leaveRemoval(alert: Failed) {
  const shown: Failed =
    alert.failure === "unanswered" ? { ...alert, failure: "failed", checking: false } : alert;
  left = [...left, shown];
  listeners.forEach((listener) => listener());
}

/** The oldest refusal handed to Home, as the removal alerts show it, with only OK. */
export function useLeftRemoval(): RemoveWorktree {
  const all = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => left,
  );
  const alert = all[0] ?? null;
  return {
    alert,
    start: undefined,
    confirm: undefined,
    dismiss: () => {
      left = left.filter((each) => each !== alert);
      listeners.forEach((listener) => listener());
    },
  };
}
