import { describe, expect, it, vi } from "vitest";

import type { WorkspaceRow } from "@/features/home/model";
import type { ConnectionState, Workspace, Worktree } from "@/shared/machines/model";
import { missingText } from "@/shared/machines/text";

import { rowDetail, worktreeMenu } from "./worktree-menu";

const main: Worktree = { root: "/srv/api", path: "/srv/api", name: "main", main: true };
const fix: Worktree = { root: "/srv/api", path: "/srv/api-fix", name: "fix/login", main: false };

function row(
  worktree: Worktree | null,
  {
    connection = "connected",
    missing = null,
  }: { connection?: ConnectionState; missing?: Workspace["missing"] } = {},
): WorkspaceRow {
  const workspace: Workspace = {
    id: "api",
    name: "api",
    directory: "~/api",
    terminalSessions: 0,
    tabs: [],
    worktree,
    group: null,
    missing,
  };
  return { key: "mac/api", machineId: "mac", machineName: "Mac", workspace, connection };
}

const handlers = () => ({ onNewWorktree: vi.fn(), onRemoveWorktree: vi.fn() });

describe("worktreeMenu", () => {
  it("offers no Worktree items outside a Git repository", () => {
    expect(worktreeMenu(row(null), handlers())).toBeNull();
  });

  it("removes any Worktree but the Main one", () => {
    expect(worktreeMenu(row(main), handlers())!.removeWorktree.onPress).toBeUndefined();
    expect(worktreeMenu(row(fix), handlers())!.removeWorktree.onPress).toBeDefined();
  });

  it("offers nothing while the Machine is not connected", () => {
    const menu = worktreeMenu(row(fix, { connection: "reconnecting" }), handlers())!;
    expect(menu.newWorktree.onPress).toBeUndefined();
    expect(menu.removeWorktree.onPress).toBeUndefined();
  });
});

describe("rowDetail", () => {
  it("names the Worktree's branch, else the directory", () => {
    expect(rowDetail(row(fix))).toEqual({ kind: "worktree", text: "fix/login" });
    expect(rowDetail(row(null))).toEqual({ kind: "directory", text: "~/api" });
  });

  it("says what is gone in their place", () => {
    expect(rowDetail(row(fix, { missing: "worktree" }))).toEqual({
      kind: "missing",
      text: missingText("worktree"),
    });
    expect(rowDetail(row(null, { missing: "directory" })).kind).toBe("missing");
  });
});
