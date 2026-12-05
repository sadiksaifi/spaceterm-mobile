import type { Href } from "expo-router";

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
 * How long a Workspace waits for its Machine to list the Workspace it was asked to switch to. A
 * Workspace closed there before this device saw it is never listed.
 */
const SWITCH_WAIT = 10_000;

/** The Workspace each Workspace switches to once listed, by `machineId/workspaceId`. */
const switches = new Map<string, { workspace: string; until: number }>();

/**
 * Asks the Workspace `key` to switch to the Workspace `workspace` of its Machine once the Machine
 * lists it, as New Worktree does with the Workspace it opened.
 */
export function askSwitch(key: string, workspace: string) {
  switches.set(key, { workspace, until: Date.now() + SWITCH_WAIT });
}

/** The Workspace `key` was asked to switch to, while it waits; `null` once its time is past. */
export function askedSwitch(key: string): string | null {
  const asked = switches.get(key);
  if (asked === undefined) return null;
  if (Date.now() < asked.until) return asked.workspace;
  switches.delete(key);
  return null;
}

/** The switch asked of `key` happened, or no longer can. */
export function dropSwitch(key: string) {
  switches.delete(key);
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
