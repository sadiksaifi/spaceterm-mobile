import type { Control } from "@/features/home/actions";
import type { WorkspaceRow } from "@/features/home/model";
import type { Worktree } from "@/shared/machines/model";

import type { WorktreeChoice } from "./grid";

/** A Workspaces sheet row's Worktree submenu: the Worktrees, then New and Remove Worktree. */
export type WorktreeMenu = {
  /** The active Worktree's, checked, among the others. */
  choices: readonly (WorktreeChoice & Control)[];
  newWorktree: Control;
  /** Unavailable for the Main Worktree. */
  removeWorktree: Control;
};

export type WorktreeHandlers = {
  onPick: (worktree: Worktree) => void;
  onNewWorktree: (() => void) | undefined;
  /** Absent while a removal is under way on the Machine. */
  onRemoveWorktree: (() => void) | undefined;
};

/**
 * The Worktree submenu of `row`, whose Worktrees are `choices`; `null` for a Workspace outside a
 * Git repository. A row whose Machine is not connected offers none of its Machine's actions.
 */
export function worktreeMenu(
  row: WorkspaceRow,
  choices: readonly WorktreeChoice[],
  { onPick, onNewWorktree, onRemoveWorktree }: WorktreeHandlers,
): WorktreeMenu | null {
  const { repository } = row.workspace;
  const active = choices.find((choice) => choice.active);
  if (repository === null || active === undefined) return null;
  const connected = row.connection === "connected";
  const available = (handler: (() => void) | undefined): Control => ({
    onPress: connected ? handler : undefined,
  });
  return {
    choices: choices.map((choice) => ({
      ...choice,
      ...available(choice.active ? undefined : () => onPick(choice.worktree)),
    })),
    newWorktree: available(onNewWorktree),
    removeWorktree: available(
      active.worktree.path === repository.root ? undefined : onRemoveWorktree,
    ),
  };
}

/**
 * What a Workspaces sheet row says under its name: the active Worktree, with the branch glyph, in
 * a Git repository; else the directory.
 */
export function rowDetail(
  row: WorkspaceRow,
  choices: readonly WorktreeChoice[],
): { kind: "worktree" | "directory"; text: string } {
  const active = choices.find((choice) => choice.active);
  return active === undefined
    ? { kind: "directory", text: row.workspace.directory }
    : { kind: "worktree", text: active.worktree.name };
}
