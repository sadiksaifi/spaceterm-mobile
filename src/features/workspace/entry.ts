import type { Href } from "expo-router";

import type { MachinesSnapshot } from "@/shared/machines/model";

import { gridView } from "./grid";
import { readGridState } from "./grid-store";
import { shownView, type SavedView } from "./saved-view";

/**
 * What a Workspace does once its Tabs show, as a menu elsewhere asked. `pick-worktree` picks the
 * Worktree at `path` as the Workspace's own Worktree menu does, opening a Tab in one with none.
 */
export type WorkspaceAction =
  | "new-tab"
  | "new-worktree"
  | "remove-worktree"
  | { kind: "pick-worktree"; path: string };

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
 * else the first, among the Tabs of its active Worktree, zoomed into its saved Pane while that Tab
 * lists it beside another. `null` opens the canvas.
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
  const { tabs } = gridView(workspace, readGridState(`${machineId}/${workspaceId}`), saved.tab);
  return shownView(saved, tabs).pane?.id ?? null;
}
