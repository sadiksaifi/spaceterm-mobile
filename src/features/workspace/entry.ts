import type { Href } from "expo-router";
import { useSyncExternalStore } from "react";

import type { MachinesSnapshot } from "@/shared/machines/model";

import { shownView, type SavedView } from "./saved-view";

/** What a Workspace does once its Tabs show, as a menu elsewhere asked. */
export type WorkspaceAction = "new-tab" | "new-worktree" | "remove-worktree";

/**
 * The actions this app asked for and the Workspace has not run yet, by `machineId/workspaceId`.
 * They stay in memory rather than in the link, so a link from another app cannot run one.
 */
const asked = new Map<string, WorkspaceAction>();

/** The action asked of the Workspace `key`, which it then no longer is. */
export function takeAction(key: string): WorkspaceAction | null {
  const action = asked.get(key) ?? null;
  asked.delete(key);
  return action;
}

/** Asks the Workspace `key` to run `action` once its Tabs show, or nothing. */
export function askAction(key: string, action: WorkspaceAction | undefined) {
  if (action === undefined) asked.delete(key);
  else asked.set(key, action);
}

/**
 * The Workspace's link. `action` runs once its Tabs show. `pane`, from `restoredPane`, opens the
 * Workspace on that Pane's screen, over its canvas, so the canvas never shows on the way in. An
 * action opens the canvas, as it changes what the Workspace shows.
 */
export function workspaceHref(
  machineId: string,
  workspaceId: string,
  { action, pane = null }: { action?: WorkspaceAction; pane?: string | null } = {},
): Href {
  askAction(`${machineId}/${workspaceId}`, action);
  if (pane !== null && action === undefined)
    return {
      pathname: "/workspace/[machineId]/[workspaceId]/pane/[paneId]",
      params: { machineId, workspaceId, paneId: pane, enter: "none" },
    };
  return { pathname: "/workspace/[machineId]/[workspaceId]", params: { machineId, workspaceId } };
}

/**
 * The Pane the Workspace opens zoomed into, as the Workspace itself would show it: the saved Tab,
 * else the first, zoomed into its saved Pane while that Tab lists it beside another. `null` opens
 * the canvas.
 */
export function restoredPane(
  { machines }: MachinesSnapshot,
  machineId: string,
  workspaceId: string,
  saved: SavedView,
): string | null {
  const machine = machines.find((each) => each.id === machineId);
  const workspace = machine?.workspaces?.find((each) => each.id === workspaceId);
  if (workspace === undefined) return null;
  return shownView(saved, workspace.tabs).pane?.id ?? null;
}

/** How long a Workspace waits for the one it was asked to switch to to be listed. */
const SWITCH_WAIT = 10_000;

/** The Workspace each Workspace switches to once that one is listed, by `machineId/workspaceId`. */
const switches = new Map<string, { to: string; until: number }>();
/** Counts the switches asked, which the Workspaces on screen watch for their own. */
let switchesAsked = 0;
const switchListeners = new Set<() => void>();

/**
 * Asks the Workspace `from` to switch to `to`, as New Worktree does for the Workspace it opened,
 * once `to` is listed and `from` is on top. A Workspace not listed in time is let go.
 */
export function askSwitch(from: string, to: string, now = Date.now()) {
  switches.set(from, { to, until: now + SWITCH_WAIT });
  switchesAsked += 1;
  switchListeners.forEach((listener) => listener());
}

/**
 * Changes as a switch is asked, so a Workspace already on top with `to` already listed takes it
 * without waiting for the next change to either.
 */
export function useSwitchesAsked(): number {
  return useSyncExternalStore(
    (listener) => {
      switchListeners.add(listener);
      return () => switchListeners.delete(listener);
    },
    () => switchesAsked,
  );
}

/**
 * The Workspace `from` was asked to switch to, while it waits: no longer asked once `listed` lists
 * it, or past its time.
 */
export function takeSwitch(
  from: string,
  listed: (key: string) => boolean,
  now = Date.now(),
): string | null {
  const asked = switches.get(from);
  if (asked === undefined) return null;
  if (now >= asked.until) {
    switches.delete(from);
    return null;
  }
  if (!listed(asked.to)) return null;
  switches.delete(from);
  return asked.to;
}
