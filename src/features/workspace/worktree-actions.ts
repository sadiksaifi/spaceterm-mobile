import type { Control } from "@/features/home/actions";
import type { WorkspaceRow } from "@/features/home/model";

/** A Workspaces sheet row's Worktree commands, beside the row's other actions. */
export type WorktreeActions = {
  newWorktree: Control;
  /** Unavailable for a Workspace in the Main Worktree. */
  removeWorktree: Control;
};

export type WorktreeHandlers = {
  onNewWorktree: (() => void) | undefined;
  /** Absent while a removal is under way on the Machine. */
  onRemoveWorktree: (() => void) | undefined;
};

/**
 * The Worktree commands of `row`; `null` for a Workspace pinned in no Worktree. A row whose
 * Machine is not connected offers none of its Machine's actions.
 */
export function worktreeActions(
  row: WorkspaceRow,
  { onNewWorktree, onRemoveWorktree }: WorktreeHandlers,
): WorktreeActions | null {
  const { repository } = row.workspace;
  if (repository === null) return null;
  const connected = row.connection === "connected";
  const available = (handler: (() => void) | undefined): Control => ({
    onPress: connected ? handler : undefined,
  });
  return {
    newWorktree: available(onNewWorktree),
    removeWorktree: available(
      repository.worktree.path === repository.root ? undefined : onRemoveWorktree,
    ),
  };
}

/**
 * What a Workspaces sheet row says under its name: its branch, with the branch glyph, in a Git
 * repository; else the directory.
 */
export function rowDetail(row: WorkspaceRow): { kind: "branch" | "directory"; text: string } {
  const { workspace } = row;
  const branch = workspace.branch ?? workspace.repository?.worktree.name;
  return branch === undefined
    ? { kind: "directory", text: workspace.directory }
    : { kind: "branch", text: branch };
}
