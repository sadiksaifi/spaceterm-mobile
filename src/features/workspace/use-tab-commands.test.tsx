import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import type {
  CommandResult,
  NewPaneResult,
  NewTabResult,
  Pane,
  Tab,
  Workspace,
} from "@/shared/machines/model";

import { pruneCommands, readCommands } from "./command-store";
import {
  useTabCommands,
  type FollowedSplit,
  type KillState,
  type SplitView,
  type TabClient,
} from "./use-tab-commands";

// The store and its expiry timer are module-wide, so a refusal left by one test keeps Jest open.
afterEach(() => pruneCommands({ starting: false, machines: [] }));

const MAIN = "/srv/api";
const FIX = "/srv/api-fix";

function pane(id: string, extra: Partial<Pane> = {}): Pane {
  return {
    id,
    name: id,
    source: null,
    side: "right",
    running: false,
    controlledElsewhere: false,
    ...extra,
  };
}

function tab(id: string, panes: Pane[] = [pane(`${id}-p`)], worktree = MAIN): Tab {
  return { id, name: id, worktree, panes };
}

const idle = tab("idle");
const busy = tab("busy", [pane("x"), pane("y", { running: true })]);

function workspace(tabs: Tab[], id = "w"): Workspace {
  return {
    id,
    name: "api",
    directory: "~/srv/api",
    terminalSessions: tabs.length,
    tabs,
    repository: {
      root: MAIN,
      worktrees: [
        { path: MAIN, name: "main" },
        { path: FIX, name: "fix" },
      ],
    },
  };
}

const done = async (): Promise<CommandResult> => ({ kind: "done" });
const refused = async (): Promise<CommandResult> => ({ kind: "failed" });

/** Each test gets its own Machine, so the grid state the app keeps does not carry over. */
let machines = 0;

async function render(
  client: Partial<TabClient>,
  tabs: Tab[] = [idle, busy],
  { saved = null, view = null }: { saved?: string | null; view?: SplitView | null } = {},
) {
  const onKill = jest.fn();
  const onOpened = jest.fn<(tab: Tab) => void>();
  const onSplit = jest.fn<(pane: Pane | null, split: FollowedSplit) => void>();
  const onSplitSent = jest.fn<(split: FollowedSplit) => void>();
  const machineId = `mac-${(machines += 1)}`;
  const full: TabClient = {
    newTab: async () => ({ kind: "done", tab: "new" }),
    newPane: async () => ({ kind: "done", pane: "new" }),
    closeTab: done,
    closePane: done,
    ...client,
  };
  const hook = await renderHook(
    ({
      listed,
      kill = "none",
      connected = true,
      shows = view,
    }: {
      listed: Workspace;
      kill?: KillState;
      connected?: boolean;
      shows?: SplitView | null;
    }) =>
      useTabCommands({
        client: full,
        machineId,
        workspace: listed,
        saved,
        onKill,
        kill,
        connected,
        onOpened,
        onSplit,
        onSplitSent,
        view: shows,
      }),
    { initialProps: { listed: workspace(tabs) } },
  );
  return { ...hook, onKill, onOpened, onSplit, onSplitSent, machineId };
}

describe("a close that waits", () => {
  it("waits while its alert is open, and not after Cancel", async () => {
    const { result } = await render({});

    await act(async () => result.current.closeTab(busy));
    expect(result.current.closing(busy.id)).toBe(true);
    expect(result.current.closing(idle.id)).toBe(false);

    await act(async () => result.current.cancel());
    expect(result.current.closing(busy.id)).toBe(false);
  });

  it("waits for the Machine, and not once it refuses", async () => {
    let answer: (result: CommandResult) => void = () => {};
    const { result } = await render({
      closeTab: () => new Promise((resolve) => (answer = resolve)),
    });

    await act(async () => result.current.closeTab(idle));
    expect(result.current.closing(idle.id)).toBe(true);

    await act(async () => answer({ kind: "failed" }));
    expect(result.current.closing(idle.id)).toBe(false);
    expect(result.current.failure).toEqual({ command: "close-tab", tab: idle, asked: false });
  });

  it("waits after the Machine closes it, until the Tab leaves the list", async () => {
    const { result, rerender } = await render({});

    await act(async () => result.current.closeTab(idle));
    expect(result.current.closing(idle.id)).toBe(true);

    await rerender({ listed: workspace([busy]) });
    expect(result.current.closing(idle.id)).toBe(false);
  });

  it("waits through Kill Workspace and the Machine's answer, until the Workspace leaves", async () => {
    const { result, rerender } = await render({}, [idle]);
    const listed = workspace([idle]);

    await rerender({ listed, kill: "asking" });
    expect(result.current.closing(idle.id)).toBe(true);
    await rerender({ listed, kill: "underway" });
    expect(result.current.closing(idle.id)).toBe(true);
    // The Machine answers before its list drops the Workspace.
    await rerender({ listed, kill: "none" });
    expect(result.current.closing(idle.id)).toBe(true);
    await rerender({ listed: workspace([]), kill: "none" });
    expect(result.current.closing(idle.id)).toBe(true);
  });

  it("does not wait once Kill Workspace is cancelled or refused", async () => {
    const { result, rerender } = await render({}, [idle]);
    const listed = workspace([idle]);

    await rerender({ listed, kill: "asking" });
    await rerender({ listed, kill: "none" });
    expect(result.current.closing(idle.id)).toBe(false);

    await rerender({ listed, kill: "asking" });
    await rerender({ listed, kill: "underway" });
    await rerender({ listed, kill: "refused" });
    expect(result.current.closing(idle.id)).toBe(false);
    // Dismissing the refusal is not the Machine killing it.
    await rerender({ listed, kill: "none" });
    expect(result.current.closing(idle.id)).toBe(false);
  });

  it("closes the alert, and stops waiting, once its Tab is gone", async () => {
    const { result, rerender } = await render({});

    await act(async () => result.current.closeTab(busy));
    await rerender({ listed: workspace([idle]) });

    expect(result.current.alert).toBeNull();
    expect(result.current.closing(busy.id)).toBe(false);
  });

  it("closes the alert, and stops waiting, once its Tab changes", async () => {
    const before = { ...busy, revision: "1" };
    const { result, rerender } = await render({}, [idle, before]);

    await act(async () => result.current.closeTab(before));
    // A Pane replaced on the Machine changes what Close Tab ends.
    await rerender({ listed: workspace([idle, { ...before, revision: "2" }]) });

    expect(result.current.alert).toBeNull();
    expect(result.current.closing(before.id)).toBe(false);
  });

  it("closes the alert, and stops waiting, once its Pane changes", async () => {
    const running = pane("y", { running: true, revision: "1" });
    const split = tab("split", [pane("x"), running]);
    const { result, rerender } = await render({}, [idle, split]);

    await act(async () => result.current.closePane(split, running));
    expect(result.current.closing(running.id)).toBe(true);
    await rerender({
      listed: workspace([idle, { ...split, panes: [pane("x"), { ...running, revision: "2" }] }]),
    });

    expect(result.current.alert).toBeNull();
    expect(result.current.closing(running.id)).toBe(false);
  });

  it("keeps the alert open, and its title on the current name, as the Tab's name changes", async () => {
    const closeTab = jest.fn<TabClient["closeTab"]>(done);
    const running = pane("y", { name: "Claude Code", running: true, revision: "1" });
    const named = { ...tab("named", [running]), name: "⠋ Claude Code", revision: "1" };
    const { result, rerender } = await render({ closeTab }, [idle, named]);

    await act(async () => result.current.closeTab(named));
    // The program retitles its Tab at the same revision, as a spinner does.
    const retitled = { ...named, name: "⠙ Claude Code" };
    await rerender({ listed: workspace([idle, retitled]) });

    expect(result.current.alert).toEqual({ kind: "close-tab", tab: retitled });
    expect(result.current.closing(named.id)).toBe(true);
    await act(async () => result.current.confirm());
    expect(closeTab).toHaveBeenCalledWith(expect.anything(), expect.anything(), retitled, true);
  });

  it("keeps a Pane's alert open, and its title on the current name, as the name changes", async () => {
    const running = pane("y", { name: "expo start", running: true, revision: "1" });
    const split = tab("split", [pane("x"), running]);
    const { result, rerender } = await render({}, [idle, split]);

    await act(async () => result.current.closePane(split, running));
    const renamed = { ...running, name: "zsh" };
    const listed = { ...split, panes: [pane("x"), renamed] };
    await rerender({ listed: workspace([idle, listed]) });

    expect(result.current.alert).toEqual({ kind: "close-pane", tab: listed, pane: renamed });
  });

  it("closes the alert, and stops waiting, once the Machine disconnects", async () => {
    const { result, rerender } = await render({});
    const listed = workspace([idle, busy]);

    await act(async () => result.current.closeTab(busy));
    await rerender({ listed, connected: false });
    expect(result.current.alert).toBeNull();
    expect(result.current.closing(busy.id)).toBe(false);

    // The alert stays closed when the Machine comes back.
    await rerender({ listed, connected: true });
    expect(result.current.alert).toBeNull();
  });

  it("waits for a Pane until the Machine answers", async () => {
    let answer: (result: CommandResult) => void = () => {};
    const { result } = await render({
      closePane: () => new Promise((resolve) => (answer = resolve)),
    });

    await act(async () => result.current.closePane(busy, busy.panes[0]));
    expect(result.current.closing(busy.panes[0].id)).toBe(true);
    expect(result.current.closing(busy.id)).toBe(false);

    await act(async () => answer({ kind: "failed" }));
    expect(result.current.closing(busy.panes[0].id)).toBe(false);
  });
});

describe("closing a Tab", () => {
  it("closes an idle Tab at once, and asks first for a Tab that runs a command", async () => {
    const closeTab = jest.fn<TabClient["closeTab"]>(done);
    const { result } = await render({ closeTab });

    await act(async () => result.current.closeTab(idle));
    expect(closeTab).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), idle, false);
    expect(result.current.alert).toBeNull();

    await act(async () => result.current.closeTab(busy));
    expect(result.current.alert).toEqual({ kind: "close-tab", tab: busy });
    await act(async () => result.current.confirm());
    expect(closeTab).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), busy, true);
    expect(result.current.alert).toBeNull();
  });

  it("sends a swiped close at once, as listed then, though the person leaves before it answers", async () => {
    let answer: (result: CommandResult) => void = () => {};
    const closeTab = jest.fn<TabClient["closeTab"]>(() => new Promise((each) => (answer = each)));
    const swiped = { ...idle, revision: "1" };
    const { result, rerender } = await render({ closeTab }, [swiped, busy]);

    // A swipe calls closeTab as it is let go, before its card has left the screen.
    await act(async () => result.current.closeTab(swiped));
    expect(closeTab).toHaveBeenCalledWith(expect.any(String), expect.anything(), swiped, false);

    // The person switches Workspaces before the Machine answers, and the close still lands.
    await rerender({ listed: workspace([tab("other")], "w-other") });
    await act(async () => answer({ kind: "done" }));
    expect(closeTab).toHaveBeenCalledTimes(1);
    expect(result.current.failure).toBeNull();
  });

  it("asks to Kill Workspace for the last Tab", async () => {
    const closeTab = jest.fn<TabClient["closeTab"]>(done);
    const { result, onKill } = await render({ closeTab }, [idle]);

    await act(async () => result.current.closeTab(idle));
    expect(onKill).toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
  });

  it("offers Try Again when the Machine refuses, which closes the Tab again", async () => {
    const closeTab = jest.fn<TabClient["closeTab"]>(refused);
    const { result } = await render({ closeTab });

    await act(async () => result.current.closeTab(idle));
    expect(result.current.failure).toEqual({ command: "close-tab", tab: idle, asked: false });

    closeTab.mockImplementationOnce(done);
    await act(async () => result.current.retry(result.current.failure!));
    expect(closeTab).toHaveBeenCalledTimes(2);
    expect(result.current.failure).toBeNull();
  });

  it("asks on Try Again when a Tab closed without asking now runs a command", async () => {
    const closeTab = jest.fn<TabClient["closeTab"]>(refused);
    const { result, rerender } = await render({ closeTab });
    await act(async () => result.current.closeTab(idle));

    const started = { ...idle, panes: [pane("idle-p", { running: true })] };
    await rerender({ listed: workspace([started, busy]) });
    await act(async () => result.current.retry(result.current.failure!));

    expect(closeTab).toHaveBeenCalledTimes(1);
    expect(result.current.alert).toEqual({ kind: "close-tab", tab: started });
  });

  it("closes an agreed Tab again on Try Again without asking again", async () => {
    const closeTab = jest.fn<TabClient["closeTab"]>(refused);
    const { result } = await render({ closeTab });

    await act(async () => result.current.closeTab(busy));
    await act(async () => result.current.confirm());
    closeTab.mockImplementationOnce(done);
    await act(async () => result.current.retry(result.current.failure!));

    expect(result.current.alert).toBeNull();
    expect(closeTab).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), busy, true);
  });

  it("treats closing a Tab's last Pane as closing the Tab", async () => {
    const closeTab = jest.fn<TabClient["closeTab"]>(done);
    const closePane = jest.fn<TabClient["closePane"]>(done);
    const { result } = await render({ closeTab, closePane });

    await act(async () => result.current.closePane(idle, idle.panes[0]));
    expect(closeTab).toHaveBeenCalledTimes(1);
    expect(closePane).not.toHaveBeenCalled();
  });
});

describe("picking a Worktree", () => {
  it("opens one Tab in a Worktree with none and shows it while the Tab is on its way", async () => {
    let answer: (result: NewTabResult) => void = () => {};
    const newTab = jest.fn<TabClient["newTab"]>(
      () => new Promise<NewTabResult>((resolve) => (answer = resolve)),
    );
    const { result, rerender } = await render({ newTab });
    const fix = { path: FIX, name: "fix" };

    await act(async () => result.current.pickWorktree(fix));
    expect(newTab).toHaveBeenCalledWith(expect.any(String), expect.anything(), fix, false);
    expect(result.current.grid.active?.name).toBe("fix");

    await act(async () => answer({ kind: "done", tab: "fresh" }));
    expect(result.current.grid.active?.name).toBe("fix");
    await rerender({ listed: workspace([idle, busy, tab("fresh", undefined, FIX)]) });
    expect(result.current.grid.tabs.map((each) => each.id)).toEqual(["fresh"]);
  });

  it("goes back to the Worktree picked before when the Tab cannot be opened", async () => {
    const review = "/srv/api-review";
    const tabs = [idle, tab("f", undefined, FIX)];
    const listed = workspace(tabs);
    const worktrees = [...listed.repository!.worktrees, { path: review, name: "review" }];
    listed.repository = { root: MAIN, worktrees };
    const newTab = async (): Promise<NewTabResult> => ({ kind: "failed" });
    const { result, rerender } = await render({ newTab }, tabs);
    await rerender({ listed });

    await act(async () => result.current.pickWorktree({ path: FIX, name: "fix" }));
    await act(async () => result.current.pickWorktree({ path: review, name: "review" }));
    expect(result.current.failure).toMatchObject({ command: "switch" });
    expect(result.current.grid.active?.name).toBe("fix");
  });

  // The Machine closed the new Tab, as from the desktop, before it listed it to this device.
  it("goes back to a Worktree with Tabs when the new Tab is still not listed after a while", async () => {
    jest.useFakeTimers();
    try {
      const { result, rerender } = await render({});
      await act(async () => result.current.pickWorktree({ path: FIX, name: "fix" }));
      expect(result.current.grid.active?.name).toBe("fix");
      expect(result.current.grid.tabs).toEqual([]);

      // Later lists have the Tabs of the other Worktree only.
      await rerender({ listed: workspace([idle, busy]) });
      await act(async () => jest.advanceTimersByTime(4900));
      expect(result.current.grid.active?.name).toBe("fix");

      await act(async () => jest.advanceTimersByTime(200));
      expect(result.current.grid.active?.name).toBe("main");
      expect(result.current.grid.tabs.map((each) => each.id)).toEqual(["idle", "busy"]);
    } finally {
      jest.useRealTimers();
    }
  });

  // The while runs from the Machine's answer, whether the Workspace shows meanwhile or not.
  it("does not wait again for a new Tab whose while ran out with another Workspace on screen", async () => {
    jest.useFakeTimers();
    try {
      const { result, rerender } = await render({});
      await act(async () => result.current.pickWorktree({ path: FIX, name: "fix" }));
      await act(async () => jest.advanceTimersByTime(1000));
      expect(result.current.grid.active?.name).toBe("fix");

      await rerender({ listed: workspace([idle], "other") });
      await act(async () => jest.advanceTimersByTime(4500));

      await rerender({ listed: workspace([idle, busy]) });
      expect(result.current.grid.active?.name).toBe("main");
      expect(result.current.grid.tabs.map((each) => each.id)).toEqual(["idle", "busy"]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows the new Tab that is listed within that while", async () => {
    jest.useFakeTimers();
    try {
      const { result, rerender, onOpened } = await render({});
      await act(async () => result.current.pickWorktree({ path: FIX, name: "fix" }));
      await act(async () => jest.advanceTimersByTime(4000));
      await rerender({ listed: workspace([idle, busy, tab("new", undefined, FIX)]) });
      await act(async () => jest.advanceTimersByTime(2000));

      expect(onOpened).toHaveBeenCalledWith(expect.objectContaining({ id: "new" }));
      expect(result.current.grid.tabs.map((each) => each.id)).toEqual(["new"]);
    } finally {
      jest.useRealTimers();
    }
  });

  it("goes back to the Worktree it showed when the Tab cannot be opened", async () => {
    const { result } = await render({ newTab: async () => ({ kind: "failed" }) });
    const fix = { path: FIX, name: "fix" };

    await act(async () => result.current.pickWorktree(fix));
    expect(result.current.failure).toEqual({ command: "switch", worktree: fix });
    expect(result.current.grid.active?.name).toBe("main");
  });
});

describe("New Pane", () => {
  const failedPane = async (): Promise<NewPaneResult> => ({ kind: "failed" });

  it("splits the Pane it split before, to the same side, on Try Again", async () => {
    const newPane = jest.fn<TabClient["newPane"]>(failedPane);
    const { result, rerender } = await render({ newPane });
    const [, last] = busy.panes;

    await act(async () => result.current.newPane(busy, last, "down"));
    expect(newPane).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.anything(),
      busy,
      last,
      "down",
      false,
    );

    // The Machine added the Pane, and its answer was lost.
    const grown = { ...busy, panes: [...busy.panes, pane("z", { source: last.id })] };
    await rerender({ listed: workspace([idle, grown]) });
    await act(async () => result.current.retry(result.current.failure!));
    expect(newPane).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.anything(),
      grown,
      last,
      "down",
      true,
    );
  });

  const splits = async (): Promise<NewPaneResult> => ({ kind: "done", pane: "z" });
  const [first] = busy.panes;
  const zoomedIn: SplitView = { tab: busy.id, pane: first.id };
  const added = pane("z", { source: first.id });
  const grown = { ...busy, panes: [...busy.panes, added] };
  /** The split `onSplit` names, sent to `side` from the view `from`. */
  const split = (side: string, from: SplitView) => expect.objectContaining({ side, from });

  it("follows the new Pane from a Pane screen once the Machine lists it, once", async () => {
    const { result, rerender, onSplit } = await render({ newPane: splits }, undefined, {
      view: zoomedIn,
    });

    await act(async () => result.current.newPane(busy, first, "right"));
    expect(onSplit).not.toHaveBeenCalled();

    await rerender({ listed: workspace([idle, grown]) });
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(onSplit).toHaveBeenCalledWith(added, split("right", zoomedIn));
    await rerender({ listed: workspace([idle, { ...grown }]) });
    expect(onSplit).toHaveBeenCalledTimes(1);
  });

  it("follows from a Tab of one Pane, whose canvas then shows two", async () => {
    const single = tab("single", [first]);
    const { result, rerender, onSplit } = await render({ newPane: splits }, [idle, single], {
      view: { tab: single.id, pane: null },
    });

    await act(async () => result.current.newPane(single, first, "down"));
    const twoPanes = { ...single, panes: [first, added] };
    await rerender({ listed: workspace([idle, twoPanes]) });
    expect(onSplit).toHaveBeenCalledWith(added, split("down", { tab: single.id, pane: null }));
  });

  // The screen holds a Tab's only Pane full page from the send until the new Pane is listed.
  it("says a followed split went to the Machine, on the tap and again on Try Again", async () => {
    const single = tab("single", [first]);
    const from = { tab: single.id, pane: null };
    const newPane = jest.fn<TabClient["newPane"]>(failedPane);
    const { result, onSplitSent } = await render({ newPane }, [idle, single], { view: from });

    await act(async () => result.current.newPane(single, first, "down"));
    expect(onSplitSent).toHaveBeenCalledTimes(1);
    expect(onSplitSent).toHaveBeenLastCalledWith(
      expect.objectContaining({ tab: single.id, source: first.id, side: "down", from }),
    );

    await act(async () => result.current.retry(result.current.failure!));
    expect(newPane).toHaveBeenCalledTimes(2);
    expect(onSplitSent).toHaveBeenCalledTimes(2);
    const [[sent], [again]] = onSplitSent.mock.calls;
    expect(again.request).toBeGreaterThan(sent.request);
  });

  it("says nothing of a split that follows no Pane", async () => {
    const { result, onSplitSent } = await render({ newPane: splits }, undefined, {
      view: { tab: busy.id, pane: null },
    });

    await act(async () => result.current.newPane(busy, first, "right"));
    expect(onSplitSent).not.toHaveBeenCalled();
  });

  it("stays put after a split on a canvas of several Panes", async () => {
    const { result, rerender, onSplit } = await render({ newPane: splits }, undefined, {
      view: { tab: busy.id, pane: null },
    });

    await act(async () => result.current.newPane(busy, first, "right"));
    await rerender({ listed: workspace([idle, grown]) });
    expect(onSplit).not.toHaveBeenCalled();
  });

  it("stays on the Tab the person switched to before the Machine listed the Pane", async () => {
    const { result, rerender, onSplit } = await render({ newPane: splits }, undefined, {
      view: zoomedIn,
    });

    await act(async () => result.current.newPane(busy, first, "right"));
    await rerender({ listed: workspace([idle, busy]), shows: { tab: idle.id, pane: null } });
    await rerender({ listed: workspace([idle, grown]), shows: { tab: idle.id, pane: null } });
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(onSplit).toHaveBeenCalledWith(null, split("right", zoomedIn));

    // The split was let go of: coming back to the Pane does not follow it later.
    await rerender({ listed: workspace([idle, { ...grown }]), shows: zoomedIn });
    expect(onSplit).toHaveBeenCalledTimes(1);
  });

  it("stays on the canvas the person zoomed out to before the Machine listed the Pane", async () => {
    const { result, rerender, onSplit } = await render({ newPane: splits }, undefined, {
      view: zoomedIn,
    });

    await act(async () => result.current.newPane(busy, first, "right"));
    await rerender({ listed: workspace([idle, grown]), shows: { tab: busy.id, pane: null } });
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(onSplit).toHaveBeenCalledWith(null, split("right", zoomedIn));
  });

  it("does not follow on Try Again once the person has left the Pane screen", async () => {
    let answer: NewPaneResult = { kind: "failed" };
    const newPane = jest.fn<TabClient["newPane"]>(async () => answer);
    const { result, rerender, onSplit } = await render({ newPane }, undefined, {
      view: zoomedIn,
    });

    await act(async () => result.current.newPane(busy, first, "right"));
    expect(result.current.failure).not.toBeNull();
    await rerender({ listed: workspace([idle, busy]), shows: { tab: busy.id, pane: null } });
    answer = { kind: "done", pane: "z" };
    await act(async () => result.current.retry(result.current.failure!));
    // Try Again sends the split again, marked as a retry.
    expect(newPane).toHaveBeenCalledTimes(2);
    expect(newPane.mock.calls[1]).toEqual([
      expect.any(String),
      expect.anything(),
      busy,
      first,
      "right",
      true,
    ]);
    await rerender({ listed: workspace([idle, grown]), shows: { tab: busy.id, pane: null } });
    // The refusal ended the first split; Try Again from the canvas follows nothing.
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(onSplit).toHaveBeenCalledWith(null, split("right", zoomedIn));
  });

  describe("sent from a view the person leaves", () => {
    /** The split answered, its Pane still to be listed, then `leave` as the person leaves. */
    async function leaveAfterAnswer(leave: (hook: Awaited<ReturnType<typeof render>>) => unknown) {
      const hook = await render({ newPane: splits }, undefined, { view: zoomedIn });
      await act(async () => void hook.result.current.newPane(busy, first, "right"));
      await act(async () => void leave(hook));
      await hook.rerender({ listed: workspace([idle, grown]) });
      return hook;
    }

    it("lets go once Close Pane is sent from it", async () => {
      const { onSplit } = await leaveAfterAnswer(({ result }) =>
        result.current.closePane(busy, first),
      );
      expect(onSplit).toHaveBeenCalledTimes(1);
      expect(onSplit).toHaveBeenCalledWith(null, split("right", zoomedIn));
    });

    it("lets go once Close Tab is sent from it", async () => {
      const { onSplit } = await leaveAfterAnswer(({ result }) => result.current.closeTab(idle));
      expect(onSplit).toHaveBeenCalledTimes(1);
      expect(onSplit).toHaveBeenCalledWith(null, split("right", zoomedIn));
    });

    it("lets go once Kill Workspace is sent", async () => {
      const { onSplit } = await leaveAfterAnswer(({ rerender }) =>
        rerender({ listed: workspace([idle, busy]), kill: "underway" }),
      );
      expect(onSplit).toHaveBeenCalledTimes(1);
      expect(onSplit).toHaveBeenCalledWith(null, split("right", zoomedIn));
    });

    it("lets go of a split answered after the person left, as the answer comes", async () => {
      let answer: (result: NewPaneResult) => void = () => {};
      const newPane = () => new Promise<NewPaneResult>((done) => (answer = done));
      const { result, rerender, onSplit } = await render({ newPane }, undefined, {
        view: zoomedIn,
      });

      let request: number | null = null;
      await act(async () => void (request = result.current.newPane(busy, first, "right")));
      // The person switches to another Tab and back before the Machine answers.
      await act(async () => result.current.leaveView());
      await act(async () => answer({ kind: "done", pane: "z" }));
      expect(onSplit).toHaveBeenCalledTimes(1);
      expect(onSplit).toHaveBeenCalledWith(
        null,
        expect.objectContaining({ request, from: zoomedIn }),
      );

      await rerender({ listed: workspace([idle, grown]) });
      expect(onSplit).toHaveBeenCalledTimes(1);
    });
  });

  it("lets go of a failed split once its Pane closed elsewhere", async () => {
    const { result, rerender } = await render({ newPane: failedPane });
    const [first, last] = busy.panes;

    await act(async () => result.current.newPane(busy, last, "right"));
    expect(result.current.failure).not.toBeNull();
    // Another device closed the Pane it split, so Try Again has no Pane to split.
    await rerender({ listed: workspace([idle, { ...busy, panes: [first] }]) });
    expect(result.current.failure).toBeNull();
  });
});

describe("Try Again from an earlier render", () => {
  it("does nothing once the person dismissed the refusal", async () => {
    const newPane = jest.fn<TabClient["newPane"]>(async () => ({ kind: "failed" }));
    const { result } = await render({ newPane });

    await act(async () => result.current.newPane(busy, busy.panes[0], "right"));
    const shown = result.current.failure!;
    const { retry } = result.current;
    await act(async () => result.current.dismissFailure(shown));
    await act(async () => retry(shown));

    expect(newPane).toHaveBeenCalledTimes(1);
  });
});

describe("a split's failure past the Machine's memory of its answer", () => {
  const failedPane = async (): Promise<NewPaneResult> => ({ kind: "failed" });
  // The native edit journal recovers a lost edit's answer for 30 minutes.
  const WINDOW = 30 * 60 * 1000;

  it("sends nothing on Try Again, as the split may have run already", async () => {
    const newPane = jest.fn<TabClient["newPane"]>(failedPane);
    const { result } = await render({ newPane });

    await act(async () => result.current.newPane(busy, busy.panes[0], "right"));
    const shown = result.current.failure!;
    expect(shown).toMatchObject({ command: "new-pane" });
    const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + WINDOW);
    try {
      await act(async () => result.current.retry(shown));
    } finally {
      now.mockRestore();
    }

    expect(newPane).toHaveBeenCalledTimes(1);
    expect(result.current.failure).toBeNull();
  });

  it("goes at its time after the person left its Workspace", async () => {
    jest.useFakeTimers();
    try {
      const { result, rerender, machineId } = await render({ newPane: failedPane });
      await act(async () => result.current.newPane(busy, busy.panes[0], "right"));
      await rerender({ listed: workspace([idle], "other") });

      await act(async () => jest.advanceTimersByTime(WINDOW));
      expect(readCommands(machineId, "w").failure).toBeNull();
      await rerender({ listed: workspace([idle, busy]) });
      expect(result.current.failure).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it("goes by itself while it shows", async () => {
    jest.useFakeTimers();
    try {
      const { result } = await render({ newPane: failedPane });
      await act(async () => result.current.newPane(busy, busy.panes[0], "right"));
      await act(async () => jest.advanceTimersByTime(WINDOW - 1));
      expect(result.current.failure).not.toBeNull();

      await act(async () => jest.advanceTimersByTime(1));
      expect(result.current.failure).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("New Tab", () => {
  it("reports the new Tab once the Machine lists it", async () => {
    const { result, rerender, onOpened } = await render({});

    await act(async () => result.current.newTab());
    expect(onOpened).not.toHaveBeenCalled();
    const fresh = tab("new");
    await rerender({ listed: workspace([idle, busy, fresh]) });
    expect(onOpened).toHaveBeenCalledWith(fresh);
  });

  it("shows the saved Tab's Worktree until a Tab is used", async () => {
    const fixed = tab("f", undefined, FIX);
    const { result } = await render({}, [idle, fixed], { saved: "f" });
    expect(result.current.grid.active?.name).toBe("fix");

    await act(async () => result.current.select(idle));
    expect(result.current.grid.active?.name).toBe("main");
  });

  it("opens again in the Worktree it was asked for when Try Again comes after a switch", async () => {
    const newTab = jest.fn<TabClient["newTab"]>(async () => ({ kind: "failed" }));
    const { result } = await render({ newTab }, [idle, busy, tab("f", undefined, FIX)]);
    const fix = { path: FIX, name: "fix" };

    await act(async () => result.current.pickWorktree(fix));
    await act(async () => result.current.newTab());
    expect(result.current.failure).toEqual({ command: "new-tab", worktree: fix });
    expect(newTab).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), fix, false);

    await act(async () => result.current.pickWorktree({ path: MAIN, name: "main" }));
    await act(async () => result.current.retry(result.current.failure!));
    // Try Again: the Machine opens no second Tab if the first opened with its answer lost.
    expect(newTab).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), fix, true);
  });

  // The Machine takes a New Tab with another target for another command, and opens a second Tab
  // beside the one whose answer was lost.
  it("sends Try Again with no Worktree when New Tab had none, though one is listed since", async () => {
    const newTab = jest.fn<TabClient["newTab"]>(async () => ({ kind: "failed" }));
    const outside = { ...workspace([idle]), repository: null };
    const { result, rerender } = await render({ newTab }, [idle]);
    await rerender({ listed: outside });

    await act(async () => result.current.newTab());
    expect(result.current.failure).toEqual({ command: "new-tab", worktree: null });
    expect(newTab).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), null, false);

    // Git is read: the Workspace now has an active Worktree.
    await rerender({ listed: workspace([idle]) });
    expect(result.current.grid.active?.name).toBe("main");
    await act(async () => result.current.retry(result.current.failure!));
    expect(newTab).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), null, true);
  });

  it("offers no Try Again for New Tab while its Worktree is not listed", async () => {
    const newTab = jest.fn<TabClient["newTab"]>(async () => ({ kind: "failed" }));
    const tabs = [idle, tab("f", undefined, FIX)];
    const { result, rerender, machineId } = await render({ newTab }, tabs);
    const fix = { path: FIX, name: "fix" };

    await act(async () => result.current.pickWorktree(fix));
    await act(async () => result.current.newTab());
    const shown = result.current.failure!;
    expect(shown).toEqual({ command: "new-tab", worktree: fix });
    // Try Again as the screen still held it when the list changed.
    const { retry } = result.current;

    const gone = workspace([idle]);
    gone.repository = { root: MAIN, worktrees: [{ path: MAIN, name: "main" }] };
    await rerender({ listed: gone });
    expect(result.current.failure).toBeNull();
    // Rather than open the Tab in another Worktree.
    await act(async () => retry(shown));
    expect(newTab).toHaveBeenCalledTimes(1);
    expect(readCommands(machineId, "w").failure).toBe(shown);

    // A list can leave the Worktrees out for a while, as while Git is still read.
    await rerender({ listed: workspace(tabs) });
    expect(result.current.failure).toBe(shown);
  });

  it("keeps a Workspace's New Tab failure for when the person comes back to it", async () => {
    let failFirst: (result: NewTabResult) => void = () => {};
    const newTab = jest
      .fn<TabClient["newTab"]>()
      .mockImplementationOnce(() => new Promise<NewTabResult>((resolve) => (failFirst = resolve)))
      .mockImplementation(() => new Promise<NewTabResult>(() => {}));
    const { result, rerender } = await render({ newTab });

    await act(async () => result.current.newTab());
    await rerender({ listed: workspace([idle], "other") });
    await act(async () => result.current.newTab());
    await act(async () => failFirst({ kind: "failed" }));
    expect(result.current.failure).toBeNull();

    await rerender({ listed: workspace([idle, busy]) });
    expect(result.current.failure).toMatchObject({ command: "new-tab" });
  });

  it("opens a Tab in another Workspace while one Workspace's New Tab is on its way", async () => {
    const newTab = jest.fn<TabClient["newTab"]>(() => new Promise<NewTabResult>(() => {}));
    const { result, rerender } = await render({ newTab });

    await act(async () => result.current.newTab());
    await rerender({ listed: workspace([idle], "other") });
    await act(async () => result.current.newTab());

    expect(newTab).toHaveBeenCalledTimes(2);
  });
});

describe("asks", () => {
  it("tells a close that asks first from one that closes at once", async () => {
    const { result } = await render({}, [idle, busy]);
    expect(result.current.asks(idle)).toBe(false);
    expect(result.current.asks(busy)).toBe(true);
    expect(result.current.asks(busy, busy.panes[0])).toBe(false);
    expect(result.current.asks(busy, busy.panes[1])).toBe(true);
  });

  it("asks for the last Tab, which closes the Workspace", async () => {
    const { result } = await render({}, [idle]);
    expect(result.current.asks(idle)).toBe(true);
    expect(result.current.asks(idle, idle.panes[0])).toBe(true);
  });
});
