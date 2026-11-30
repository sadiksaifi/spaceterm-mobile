import { describe, expect, it, vi } from "vitest";

import type { WorkspaceRow } from "@/features/home/model";
import type { ConnectionState, Workspace, Worktree } from "@/shared/machines/model";

import { rowDetail, worktreeMenu } from "./worktree-menu";

const main: Worktree = { path: "~/api", name: "main" };
const fix: Worktree = { path: "~/api-fix", name: "fix/login" };

function row(inRepository = true, connection: ConnectionState = "connected"): WorkspaceRow {
  const workspace: Workspace = {
    id: "api",
    name: "api",
    directory: "~/api",
    terminalSessions: 0,
    tabs: [],
    repository: inRepository ? { root: main.path, worktrees: [main, fix] } : null,
  };
  return { key: "mac/api", machineId: "mac", machineName: "Mac", workspace, connection };
}

const choices = (active: Worktree) =>
  [main, fix].map((worktree) => ({ worktree, active: worktree === active }));

const handlers = () => ({
  onPick: vi.fn(),
  onNewWorktree: vi.fn(),
  onRemoveWorktree: vi.fn(),
});

describe("worktreeMenu", () => {
  it("offers no Worktree submenu outside a Git repository", () => {
    expect(worktreeMenu(row(false), [], handlers())).toBeNull();
  });

  it("picks another Worktree, and not the active one again", () => {
    const actions = handlers();
    const menu = worktreeMenu(row(), choices(main), actions)!;

    expect(menu.choices.map((each) => each.active)).toEqual([true, false]);
    expect(menu.choices[0].onPress).toBeUndefined();
    menu.choices[1].onPress?.();
    expect(actions.onPick).toHaveBeenCalledWith(fix);
  });

  it("removes any Worktree but the Main one", () => {
    expect(worktreeMenu(row(), choices(main), handlers())!.removeWorktree.onPress).toBeUndefined();
    expect(worktreeMenu(row(), choices(fix), handlers())!.removeWorktree.onPress).toBeDefined();
  });

  it("offers none of the Machine's actions while it is not connected", () => {
    const menu = worktreeMenu(row(true, "reconnecting"), choices(fix), handlers())!;

    expect(menu.choices.every((each) => each.onPress === undefined)).toBe(true);
    expect(menu.newWorktree.onPress).toBeUndefined();
    expect(menu.removeWorktree.onPress).toBeUndefined();
  });
});

describe("rowDetail", () => {
  it("names the active Worktree in a Git repository, else the directory", () => {
    expect(rowDetail(row(), choices(fix))).toEqual({ kind: "worktree", text: "fix/login" });
    expect(rowDetail(row(false), [])).toEqual({ kind: "directory", text: "~/api" });
  });
});
