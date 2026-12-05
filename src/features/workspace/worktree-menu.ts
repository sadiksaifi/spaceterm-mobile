import type { Control } from "@/features/home/actions";
import type { WorkspaceRow } from "@/features/home/model";
import { missingText } from "@/shared/machines/text";

/** A Workspaces sheet row's Worktree items: New Worktree, then Remove Worktree. */
export type WorktreeMenu = {
  newWorktree: Control;
  /** Unavailable for the Main Worktree. */
  removeWorktree: Control;
};

export type WorktreeHandlers = {
  onNewWorktree: (() => void) | undefined;
  /** Absent while a removal is under way on the Machine. */
  onRemoveWorktree: (() => void) | undefined;
};

/**
 * The Worktree items of `row`; `null` for a Workspace outside a Git repository. A row whose Machine
 * is not connected offers none of its Machine's actions.
 */
export function worktreeMenu(
  row: WorkspaceRow,
  { onNewWorktree, onRemoveWorktree }: WorktreeHandlers,
): WorktreeMenu | null {
  const { worktree } = row.workspace;
  if (worktree === null) return null;
  const connected = row.connection === "connected";
  const available = (handler: (() => void) | undefined): Control => ({
    onPress: connected ? handler : undefined,
  });
  return {
    newWorktree: available(onNewWorktree),
    removeWorktree: available(worktree.main ? undefined : onRemoveWorktree),
  };
}

/**
 * What a Workspaces sheet row says under its name: what of its directory is gone; else its
 * Worktree's branch, with the branch glyph; else the directory.
 */
export function rowDetail(row: WorkspaceRow): {
  kind: "missing" | "worktree" | "directory";
  text: string;
} {
  const { worktree, missing, directory } = row.workspace;
  if (missing !== null) return { kind: "missing", text: missingText(missing) };
  return worktree === null
    ? { kind: "directory", text: directory }
    : { kind: "worktree", text: worktree.name };
}
