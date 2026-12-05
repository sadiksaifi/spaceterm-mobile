import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import type {
  Worktree,
  WorktreeRemoval,
  WorktreeRemovalCheck,
  WorktreeRemovalReview,
} from "@/shared/machines/model";

import { leaveRemoval, useLeftRemoval } from "./left-removals";
import { useRemoveWorktree, type RemovalAlert, type RemovalClient } from "./use-remove-worktree";

const main: Worktree = { root: "/srv/api", path: "/srv/api", name: "main", main: true };
const fix: Worktree = { root: "/srv/api", path: "/srv/api-fix", name: "fix", main: false };
const review: WorktreeRemovalReview = {
  worktree: fix,
  changes: true,
  submodules: false,
  workspaces: 1,
  sessions: 2,
  confirmation: "c1",
};

/** The Workspaces the Machine says are gone. */
const gone = new Set<string>();

async function render(
  client: Partial<RemovalClient>,
  { worktree = fix, connected = true }: { worktree?: Worktree; connected?: boolean } = {},
) {
  gone.clear();
  const full = {
    checkWorktreeRemoval: jest.fn(async (): Promise<WorktreeRemovalCheck> => ({
      kind: "review",
      review,
    })),
    removeWorktree: jest.fn(async (): Promise<WorktreeRemoval> => ({ kind: "removed" })),
    ...client,
  };
  const hook = await renderHook(
    ({ workspaceId }: { workspaceId: string }) =>
      useRemoveWorktree({
        client: full,
        machineId: "m1",
        workspaceId,
        worktree,
        connected,
        gone: (_machine, workspace) => gone.has(workspace),
      }),
    { initialProps: { workspaceId: "w1" } },
  );
  return { ...hook, client: full };
}

describe("useRemoveWorktree", () => {
  it("offers no remove for the Main Worktree or a Machine that is not connected", async () => {
    expect((await render({}, { worktree: main })).result.current.start).toBeUndefined();
    expect((await render({}, { connected: false })).result.current.start).toBeUndefined();
    expect((await render({})).result.current.start).toBeDefined();
  });

  it("asks with what the Machine checked, and removes with that check", async () => {
    const { result, client } = await render({});

    await act(async () => result.current.start?.());
    expect(result.current.alert).toEqual({ kind: "confirm", review });

    await act(async () => result.current.confirm?.());
    expect(client.removeWorktree).toHaveBeenCalledWith("m1", review);
    expect(result.current.alert).toBeNull();
  });

  it("says why when the Machine refuses the remove", async () => {
    const { result } = await render({
      removeWorktree: async () => ({ kind: "failed", failure: "changed" }),
    });

    await act(async () => result.current.start?.());
    await act(async () => result.current.confirm?.());

    expect(result.current.alert).toEqual({
      kind: "failed",
      worktree: fix,
      failure: "changed",
      checking: false,
    });
  });

  it("removes nothing when the Machine cannot check, and says so", async () => {
    const { result, client } = await render({
      checkWorktreeRemoval: async () => ({ kind: "failed", failure: "failed" }),
    });

    await act(async () => result.current.start?.());

    expect(result.current.alert).toEqual({
      kind: "failed",
      worktree: fix,
      failure: "failed",
      checking: true,
    });
    expect(client.removeWorktree).not.toHaveBeenCalled();
  });

  it("shows nothing when the check finds that a remove whose answer was lost went through", async () => {
    const { result, client } = await render({
      checkWorktreeRemoval: async () => ({ kind: "resumed", removal: { kind: "removed" } }),
    });

    await act(async () => result.current.start?.());

    expect(result.current.alert).toBeNull();
    expect(client.removeWorktree).not.toHaveBeenCalled();
  });

  it("says why when the check finds that a remove whose answer was lost was refused", async () => {
    const { result } = await render({
      checkWorktreeRemoval: async () => ({
        kind: "resumed",
        removal: { kind: "failed", failure: "failed" },
      }),
    });

    await act(async () => result.current.start?.());

    expect(result.current.alert).toEqual({
      kind: "failed",
      worktree: fix,
      failure: "failed",
      checking: false,
    });
  });

  it("drops a check that answers after the person left its Workspace", async () => {
    let answer: (check: WorktreeRemovalCheck) => void = () => {};
    const { result, rerender } = await render({
      checkWorktreeRemoval: () => new Promise((resolve) => (answer = resolve)),
    });

    await act(async () => result.current.start?.());
    await rerender({ workspaceId: "w2" });
    await rerender({ workspaceId: "w1" });
    await act(async () => answer({ kind: "review", review }));

    expect(result.current.alert).toBeNull();
    expect(result.current.start).toBeDefined();
  });

  it("checks one Worktree at a time on a Machine, across its Workspaces", async () => {
    let answer: (check: WorktreeRemovalCheck) => void = () => {};
    const { result, rerender } = await render({
      checkWorktreeRemoval: () => new Promise((resolve) => (answer = resolve)),
    });

    await act(async () => result.current.start?.());
    await rerender({ workspaceId: "w2" });
    expect(result.current.start).toBeUndefined();

    await act(async () => answer({ kind: "review", review }));
    expect(result.current.start).toBeDefined();
  });

  it("drops a Workspace's question when another Workspace checks on the same Machine", async () => {
    const { result, rerender } = await render({});

    await act(async () => result.current.start?.());
    await rerender({ workspaceId: "w2" });
    await act(async () => result.current.start?.());
    expect(result.current.alert).toEqual({ kind: "confirm", review });

    await rerender({ workspaceId: "w1" });
    expect(result.current.alert).toBeNull();
  });

  it("keeps a Workspace's refusal while another Workspace asks", async () => {
    const { result, rerender } = await render({
      removeWorktree: async () => ({ kind: "failed", failure: "locked" }),
    });

    await act(async () => result.current.start?.());
    await act(async () => result.current.confirm?.());
    await rerender({ workspaceId: "w2" });
    await act(async () => result.current.start?.());
    await rerender({ workspaceId: "w1" });

    expect(result.current.alert).toEqual({
      kind: "failed",
      worktree: fix,
      failure: "locked",
      checking: false,
    });
  });

  it("tries a remove whose answer was lost again from its alert", async () => {
    const checkWorktreeRemoval = jest
      .fn<RemovalClient["checkWorktreeRemoval"]>()
      .mockResolvedValueOnce({ kind: "review", review })
      .mockResolvedValueOnce({ kind: "resumed", removal: { kind: "removed" } });
    const { result, client } = await render({
      checkWorktreeRemoval,
      removeWorktree: async () => ({ kind: "failed", failure: "unanswered" }),
    });

    await act(async () => result.current.start?.());
    await act(async () => result.current.confirm?.());
    expect(result.current.alert).toMatchObject({ kind: "failed", failure: "unanswered" });

    await act(async () => result.current.confirm?.());
    expect(client.checkWorktreeRemoval).toHaveBeenLastCalledWith("m1", fix);
    expect(result.current.alert).toBeNull();
  });

  it("holds Try Again while another Workspace's check is under way on the Machine", async () => {
    let answer: (check: WorktreeRemovalCheck) => void = () => {};
    const checkWorktreeRemoval = jest
      .fn<RemovalClient["checkWorktreeRemoval"]>()
      .mockResolvedValueOnce({ kind: "review", review })
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const { result, rerender } = await render({
      checkWorktreeRemoval,
      removeWorktree: async () => ({ kind: "failed", failure: "unanswered" }),
    });

    await act(async () => result.current.start?.());
    await act(async () => result.current.confirm?.());
    await rerender({ workspaceId: "w2" });
    await act(async () => result.current.start?.());
    await rerender({ workspaceId: "w1" });

    expect(result.current.confirm).toBeUndefined();
    expect(result.current.alert).toMatchObject({ kind: "failed", failure: "unanswered" });

    await act(async () => answer({ kind: "review", review }));
    expect(result.current.confirm).toBeDefined();
  });

  describe("a refusal for a Workspace that is gone", () => {
    /** Home's alert, which takes it away once read. */
    async function home() {
      const { result } = await renderHook(() => useLeftRemoval());
      const { alert } = result.current;
      await act(async () => result.current.dismiss());
      return alert;
    }
    // The screens of earlier tests closed with their refusals, which went to Home.
    beforeEach(async () => {
      while ((await home()) !== null);
    });
    const afterClosing: Extract<RemovalAlert, { kind: "failed" }> = {
      kind: "failed",
      worktree: fix,
      failure: "changed-after-closing",
      checking: false,
    };

    it("goes to Home, as the Machine killed the Workspace before Git refused", async () => {
      let answer: (removal: WorktreeRemoval) => void = () => {};
      const { result, rerender } = await render({
        removeWorktree: () => new Promise((resolve) => (answer = resolve)),
      });
      await act(async () => result.current.start?.());
      await act(async () => result.current.confirm?.());

      gone.add("w1");
      await rerender({ workspaceId: "w1" });
      await act(async () => answer({ kind: "failed", failure: "changed-after-closing" }));

      expect(result.current.alert).toBeNull();
      expect(await home()).toEqual(afterClosing);
      expect(await home()).toBeNull();
    });

    it("goes to Home when the Workspace goes after the refusal shows", async () => {
      const { result, rerender } = await render({
        removeWorktree: async () => ({ kind: "failed", failure: "changed-after-closing" }),
      });
      await act(async () => result.current.start?.());
      await act(async () => result.current.confirm?.());
      expect(result.current.alert).toEqual(afterClosing);

      gone.add("w1");
      await rerender({ workspaceId: "w1" });

      expect(result.current.alert).toBeNull();
      expect(await home()).toEqual(afterClosing);
    });

    it("goes to Home once its screen has closed, as the Machine left it", async () => {
      let answer: (removal: WorktreeRemoval) => void = () => {};
      const { result, unmount } = await render({
        removeWorktree: () => new Promise((resolve) => (answer = resolve)),
      });
      await act(async () => result.current.start?.());
      await act(async () => result.current.confirm?.());

      await unmount();
      await act(async () => answer({ kind: "failed", failure: "unanswered" }));

      expect(await home()).toEqual({ ...afterClosing, failure: "unanswered" });
    });

    it("goes to Home with the screen, kept for a Workspace the person had left", async () => {
      const { result, rerender, unmount } = await render({
        removeWorktree: async () => ({ kind: "failed", failure: "changed-after-closing" }),
      });
      await act(async () => result.current.start?.());
      await act(async () => result.current.confirm?.());

      await rerender({ workspaceId: "w2" });
      expect(result.current.alert).toBeNull();
      await unmount();

      expect(await home()).toEqual(afterClosing);
      expect(await home()).toBeNull();
    });

    it("goes to Home when its answer and the screen closing come together", async () => {
      let answer: (removal: WorktreeRemoval) => void = () => {};
      const { result, unmount } = await render({
        removeWorktree: () => new Promise((resolve) => (answer = resolve)),
      });
      await act(async () => result.current.start?.());
      await act(async () => result.current.confirm?.());

      await act(async () => {
        answer({ kind: "failed", failure: "changed-after-closing" });
        // The answer is read before the screen closes, in the same batch.
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
        void unmount();
      });

      expect(await home()).toEqual(afterClosing);
    });

    it("comes to Home one at a time, each counted apart from the one before", async () => {
      const interrupted = { ...afterClosing, failure: "interrupted" as const };
      leaveRemoval(afterClosing);
      leaveRemoval(interrupted);
      const { result } = await renderHook(() => useLeftRemoval());
      const first = result.current;
      await act(async () => first.dismiss());
      const second = result.current;
      await act(async () => second.dismiss());

      expect([first.alert, second.alert]).toEqual([afterClosing, interrupted]);
      expect(second.order).toBe(first.order + 1);
      expect(result.current.alert).toBeNull();
    });
  });
});
