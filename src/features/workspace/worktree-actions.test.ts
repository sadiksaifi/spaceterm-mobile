import { describe, expect, it, vi } from "vitest";

import type { WorkspaceRow } from "@/features/home/model";
import type { ConnectionState, Workspace, Worktree } from "@/shared/machines/model";

import { rowDetail, worktreeActions } from "./worktree-actions";

const main: Worktree = { path: "~/api", name: "main" };
const fix: Worktree = { path: "~/api-fix", name: "fix/login" };

function row(
  worktree: Worktree | null,
  connection: ConnectionState = "connected",
  branch?: string,
): WorkspaceRow {
  const workspace: Workspace = {
    id: "api",
    name: "api",
    directory: worktree?.path ?? "~/notes",
    ...(branch === undefined ? {} : { branch }),
    terminalSessions: 0,
    tabs: [],
    repository: worktree === null ? null : { root: main.path, worktree },
    group: null,
  };
  return { key: "mac/api", machineId: "mac", machineName: "Mac", workspace, connection };
}

const handlers = () => ({ onNewWorktree: vi.fn(), onRemoveWorktree: vi.fn() });

describe("worktreeActions", () => {
  it("offers none for a Workspace pinned in no Worktree", () => {
    expect(worktreeActions(row(null), handlers())).toBeNull();
  });

  it("removes the Worktree of any Workspace but one in the Main Worktree", () => {
    expect(worktreeActions(row(main), handlers())!.removeWorktree.onPress).toBeUndefined();
    const actions = handlers();
    worktreeActions(row(fix), actions)!.removeWorktree.onPress?.();
    expect(actions.onRemoveWorktree).toHaveBeenCalled();
  });

  it("offers none of the Machine's actions while it is not connected", () => {
    const actions = worktreeActions(row(fix, "reconnecting"), handlers())!;

    expect(actions.newWorktree.onPress).toBeUndefined();
    expect(actions.removeWorktree.onPress).toBeUndefined();
  });
});

describe("rowDetail", () => {
  it("names the branch in a Git repository, else the directory", () => {
    expect(rowDetail(row(fix, "connected", "fix/login"))).toEqual({
      kind: "branch",
      text: "fix/login",
    });
    // A detached HEAD names the Worktree's short commit.
    expect(rowDetail(row({ path: "~/api-bisect", name: "eac6ef1" }))).toEqual({
      kind: "branch",
      text: "eac6ef1",
    });
    expect(rowDetail(row(null))).toEqual({ kind: "directory", text: "~/notes" });
  });
});
