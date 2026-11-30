import { describe, expect, it } from "vitest";

import { takeAction, workspaceHref } from "./entry";

describe("workspaceHref", () => {
  it("links the Workspace's canvas", () => {
    expect(workspaceHref("mac", "w1")).toEqual({
      pathname: "/workspace/[machineId]/[workspaceId]",
      params: { machineId: "mac", workspaceId: "w1" },
    });
  });

  it("runs an asked action once, and none it was not asked for", () => {
    workspaceHref("mac", "w1", { action: "new-tab" });

    expect(takeAction("mac/w1")).toBe("new-tab");
    expect(takeAction("mac/w1")).toBeNull();
  });

  it("carries the Worktree a pick from another Workspace asked for", () => {
    workspaceHref("mac", "w2", { action: { kind: "pick-worktree", path: "/srv/api-fix" } });

    expect(takeAction("mac/w2")).toEqual({ kind: "pick-worktree", path: "/srv/api-fix" });
  });

  it("drops an earlier action when the Workspace opens without one", () => {
    workspaceHref("mac", "w1", { action: "new-tab" });
    workspaceHref("mac", "w1");

    expect(takeAction("mac/w1")).toBeNull();
  });
});
