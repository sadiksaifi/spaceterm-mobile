import { describe, expect, it } from "vitest";

import type { Workspace, Worktree } from "@/shared/machines/model";

import type { WorkspaceScreenProps } from "./props";
import { headerTitle, worktreeMenu } from "./worktree-menu";

const main: Worktree = { path: "~/api", name: "main" };
const fix: Worktree = { path: "~/api-fix", name: "fix/login" };

function workspace(extra: Partial<Workspace> = {}): Workspace {
  return {
    id: "api",
    name: "api",
    directory: "~/api",
    terminalSessions: 0,
    tabs: [],
    repository: null,
    ...extra,
  };
}

const repository = { root: main.path, worktrees: [main, fix] };

/** The screen's props as far as the Worktree menu reads them. */
function props(
  ws: Workspace,
  { connected = true, worktrees = [] as Worktree[], active = main } = {},
): WorkspaceScreenProps {
  return {
    view: connected
      ? { kind: "tabs", machine: { id: "mac", name: "Mac" }, workspace: ws }
      : {
          kind: "unreachable",
          machine: { id: "mac", name: "Mac" },
          workspace: ws,
          state: "reconnecting",
        },
    commands: {
      grid: {
        worktrees: worktrees.map((worktree) => ({ worktree, active: worktree === active })),
      },
      pickWorktree: () => {},
    },
    onNewWorktree: () => {},
    removal: { start: undefined },
  } as unknown as WorkspaceScreenProps;
}

function titleOf(screen: WorkspaceScreenProps) {
  return headerTitle(screen.view, worktreeMenu(screen));
}

describe("the header title", () => {
  it("is the control that opens the Worktree menu in a repository", () => {
    const title = titleOf(
      props(workspace({ repository }), { worktrees: [main, fix], active: fix }),
    );
    expect(title.kind).toBe("pill");
    if (title.kind !== "pill") return;
    expect(title.name).toBe("api");
    expect(title.menu.active).toBe(fix);
    expect(title.menu.choices.map((choice) => choice.worktree.name)).toEqual(["main", "fix/login"]);
  });

  it("stays that control, its menu disabled, while the Machine is not connected", () => {
    const title = titleOf(
      props(workspace({ repository }), { connected: false, worktrees: [main, fix] }),
    );
    expect(title).toMatchObject({ kind: "pill", menu: { connected: false, active: main } });
  });

  it("is the system's title outside a repository", () => {
    expect(titleOf(props(workspace()))).toEqual({ kind: "plain", name: "api", subtitle: null });
  });

  it("is the system's title over the branch while the Machine lists no Worktrees", () => {
    expect(titleOf(props(workspace({ repository, branch: "main" })))).toEqual({
      kind: "plain",
      name: "api",
      subtitle: "main",
    });
  });
});
