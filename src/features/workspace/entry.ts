import type { Href } from "expo-router";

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

/**
 * The Workspace's link. `action` runs once its Tabs show. `instant` skips the transition, as
 * changing Workspace from the Workspaces sheet does. The Workspace opens as this device left it:
 * a Tab that was zoomed into a Pane shows that Pane's screen over its canvas at once.
 */
export function workspaceHref(
  machineId: string,
  workspaceId: string,
  { action, instant = false }: { action?: WorkspaceAction; instant?: boolean } = {},
): Href {
  const key = `${machineId}/${workspaceId}`;
  if (action === undefined) asked.delete(key);
  else asked.set(key, action);
  enteringInstantly = instant;
  return { pathname: "/workspace/[machineId]/[workspaceId]", params: { machineId, workspaceId } };
}

/** The Workspace route's name on the app's stack. */
export const WORKSPACE_ROUTE = "workspace/[machineId]/[workspaceId]";

let enteringInstantly = false;

/**
 * Whether the Workspace on its way in skips its transition. The Workspace reads it as it comes in
 * and sets its own transition back, so leaving it still animates.
 */
export function entersInstantly(): boolean {
  return enteringInstantly;
}

/** Called once the Workspace is in. */
export function enteredInstantly() {
  enteringInstantly = false;
}
