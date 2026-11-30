import { useEffect, useEffectEvent, useRef, useState } from "react";

import type {
  CommandResult,
  MachineClient,
  NewPaneResult,
  NewTabResult,
  Pane,
  SplitSide,
  Tab,
  Workspace,
  Worktree,
} from "@/shared/machines/model";

import { answerCommand, expired, readCommands, toggled, useCommands } from "./command-store";
import {
  closePaneStep,
  closeTabStep,
  gridView,
  pick,
  revealed,
  type GridState,
  type GridView,
} from "./grid";
import { useGridState } from "./grid-store";

export type TabClient = Pick<MachineClient, "newTab" | "newPane" | "closeTab" | "closePane">;

/** The alert a close opened: the Tab or Pane runs a command, or another device controls it. */
export type TabAlert =
  | { kind: "close-tab"; tab: Tab }
  | { kind: "close-pane"; tab: Tab; pane: Pane };

/** Where the Workspace's Kill Workspace stands: its alert is open, it was sent, or it was refused. */
export type KillState = "none" | "asking" | "underway" | "refused";

/** A command the Machine refused, or did not answer. */
export type TabFailure =
  /** `asked`: the person agreed to the close, so Try Again closes without asking again. */
  | { command: "close-tab"; tab: Tab; asked: boolean }
  | { command: "close-pane"; tab: Tab; pane: Pane; asked: boolean }
  /**
   * `worktree`: the active Worktree then, where Try Again opens the Tab while it is listed, or
   * `null` when the Machine listed none then. Try Again sends the same one, `null` too: another
   * target is another command to the Machine, which would then open a second Tab beside the one
   * the lost answer was for.
   */
  | { command: "new-tab"; worktree: Worktree | null }
  /**
   * `source`: the Pane it split, which Try Again splits again on the same `side` while it is
   * listed, following the new Pane by the rule for a split from the view shown then.
   */
  | { command: "new-pane"; tab: Tab; source: Pane; side: SplitSide }
  /** Picking a Worktree with no Tab opens one there; this is that Tab not opening. */
  | { command: "switch"; worktree: Worktree };

export type TabCommands = {
  grid: GridView;
  alert: TabAlert | null;
  /** The last refusal, until Try Again or Cancel, and while what it names is still listed. */
  failure: TabFailure | null;
  /**
   * Whether a close of the Tab or Pane `id` waits on the person or the Machine: its alert, or the
   * Kill Workspace that closing the last Tab asks for, is open or under way; the Machine has not
   * answered; or the Machine closed it, or killed the Workspace, and still lists it.
   */
  closing: (id: string) => boolean;
  /**
   * Whether closing `tab`, or its Pane `pane`, asks first: its own alert, or Kill Workspace for the
   * last Tab.
   */
  asks: (tab: Tab, pane?: Pane) => boolean;
  /** Remembers `tab` as the Tab used last, whose Worktree shows. */
  select: (tab: Tab) => void;
  /**
   * Shows `tab` as a link to one of its Panes asks: used last, in its Worktree, though the person
   * picked another.
   */
  reveal: (tab: Tab) => void;
  newTab: () => void;
  /**
   * Splits `source` to its `side`. A split from a Pane screen of `tab`, or from `tab` while it has
   * one Pane, follows its new Pane: `onSplit` gets it once it is listed, if that view still shows.
   * Gives the request of a split that follows, which `onSplit` and `onSplitLate` name, or `null`.
   */
  newPane: (tab: Tab, source: Pane, side: SplitSide) => number | null;
  closeTab: (tab: Tab) => void;
  closePane: (tab: Tab, pane: Pane) => void;
  pickWorktree: (worktree: Worktree) => void;
  /** Close Tab or Close Pane in the alert. */
  confirm: () => void;
  /** Cancel in the alert, or the alert closing by itself. */
  cancel: () => void;
  /**
   * The person leaves the view shown, as by a Tab switch or Zoom Out, or the app goes to the
   * background: no split sent before brings its new Pane's screen.
   */
  leaveView: () => void;
  retry: (failure: TabFailure) => void;
  dismissFailure: (failure: TabFailure) => void;
};

/**
 * How long after its answer a split's new Pane may go unlisted before `onSplitLate`. The Machine
 * may send the split on a connection of its own, so its list can come later than its answer.
 */
const UNLISTED_FOR = 2000;

/**
 * How long after the Machine's answer a new Tab may go unlisted and still keep its Worktree
 * showing. A Tab closed on the Machine before this device saw it is never listed: past this, the
 * Workspace shows a Worktree that has Tabs.
 */
const UNLISTED_TAB_FOR = 5000;

/** `expecting` while the Machine has not answered New Tab yet. */
const PENDING = "";

/**
 * What a Workspace shows while it has focus: the selected Tab, and the Pane zoomed into, `null` on
 * the canvas.
 */
export type SplitView = { tab: string; pane: string | null };

/**
 * A split that follows its new Pane: `request` names it, sent for `source` of `tab` from the view
 * `from`.
 */
export type FollowedSplit = {
  request: number;
  tab: string;
  source: string;
  side: SplitSide;
  from: SplitView;
};

/** A split the Machine answered, whose new Pane is `pane`, sent in the view's `generation`. */
type Following = FollowedSplit & { pane: string; generation: number };

/** Whether `live`, what the Workspace shows now, is still `from`, the view a split came from. */
export function stillShows(from: SplitView, live: SplitView | null): boolean {
  return live !== null && live.tab === from.tab && live.pane === from.pane;
}

/** What the screen keeps of a Workspace while it shows it. Its commands outlive it: `command-store`. */
type Local = {
  alert: TabAlert | null;
  /**
   * The split Pane whose screen opens once the Machine lists it, if `from`, the view the split
   * came from, still shows then.
   */
  following: Following | null;
};

const NO_LOCAL: Local = { alert: null, following: null };

/**
 * The commands of a Workspace's Tabs and Panes. Closing asks first when a Pane runs a command or
 * another device controls it, and asks to Kill Workspace, through `onKill`, for the last Tab. New
 * Tab opens in the active Worktree, and `onOpened` gets it once the Machine lists it. A refused
 * command becomes `failure`, which offers Try Again on the Tab or Pane as listed then.
 */
export function useTabCommands({
  client,
  machineId,
  workspace,
  saved,
  onKill,
  kill,
  connected,
  onOpened,
  onSplit,
  onSplitLate,
  onSplitSent,
  view = null,
}: {
  client: TabClient;
  machineId: string;
  workspace: Workspace;
  /** The Tab this device saved as selected, whose Worktree shows before any Tab is used. */
  saved: string | null;
  onKill: () => void;
  kill: KillState;
  /** Whether the Machine is connected. Leaving it closes the alert. */
  connected: boolean;
  onOpened?: (tab: Tab) => void;
  /**
   * The end of a split that follows its new Pane, once for each: `pane` once the Machine lists it
   * while `view` still shows `split.from` and lists `split.source`, which `onSplit` checks again
   * against what shows at that moment, as a Tab arriving in the same listing may have changed it
   * since this render. `null` once the split will not bring its screen: refused, its source gone,
   * or the view left, by `view` or by `leaveView`, before the Pane is listed.
   */
  onSplit?: (pane: Pane | null, split: FollowedSplit) => void;
  /** A split that follows its new Pane still waits for it `UNLISTED_FOR` after the answer. */
  onSplitLate?: (split: FollowedSplit) => void;
  /** A split that follows its new Pane went to the Machine, by a tap or by Try Again. */
  onSplitSent?: (split: FollowedSplit) => void;
  /** What the Workspace shows, `null` while another screen covers it. */
  view?: SplitView | null;
}): TabCommands {
  const key = `${machineId}/${workspace.id}`;
  const [state, updateGrid] = useGridState(key);
  // The alert and the split to follow, by Workspace.
  const [stored, setStored] = useState<Readonly<Record<string, Local>>>({});
  const local = stored[key] ?? NO_LOCAL;
  // A split brings its new Pane's screen only while the person stays on the view it was sent from.
  // `generation` counts the times they left it: a Tab or Workspace switch, Zoom Out, a close or
  // Kill Workspace sent, the Machine leaving or coming back, or the app going to the background.
  // A split sent in an earlier generation, or answered then, lets go of its hold and stays put.
  const generation = useRef(0);
  const requests = useRef(0);
  // The split to follow as of the last render, and the one whose end `onSplit` has had.
  const followingNow = useRef<Following | null>(null);
  const consumed = useRef<Following | null>(null);
  const leaveView = () => {
    generation.current += 1;
    const left = followingNow.current;
    if (left === null || consumed.current === left) return;
    consumed.current = left;
    onSplit?.(null, left);
  };
  const leave = useEffectEvent(leaveView);
  // Leaving a Workspace closes its alert and forgets a split to follow.
  useEffect(
    () => () => {
      leave();
      setStored((all) => {
        if (!(key in all)) return all;
        const { [key]: _left, ...rest } = all;
        return rest;
      });
    },
    [key],
  );
  // The commands under way, the closes sent, and the last refusal, kept above the screen, so they
  // hold while the person is in another Workspace. A Tab or Pane the Machine closed stays in
  // `closing` until it is no longer listed, where `closing` stops reading it.
  const [commands, changeHere] = useCommands(machineId, workspace.id);
  // As of the last event rather than the last render.
  const underway = (failure: TabFailure) =>
    readCommands(machineId, workspace.id).underway.has(flightId(failure));
  // The Workspace as listed at the last render, for a Try Again from an earlier one.
  const listedNow = useRef(workspace);
  useEffect(() => {
    listedNow.current = workspace;
  });
  // The Machine leaving, or coming back with the Workspace as it was, leaves the view.
  useEffect(() => () => leave(), [connected]);
  const markClosing = (id: string, sent: boolean) =>
    changeHere((all) => ({ ...all, closing: toggled(all.closing, id, sent) }));
  // The Machine answers a Kill before it stops listing the Workspace. A Kill it did not refuse
  // stays pending until then, so the swiped card does not come back on its way out.
  const [lastKill, setLastKill] = useState({ key, kill, killed: false });
  const killed =
    lastKill.key === key && kill === "none" && (lastKill.killed || lastKill.kill === "underway");
  if (lastKill.key !== key || lastKill.kill !== kill || lastKill.killed !== killed) {
    setLastKill({ key, kill, killed });
  }
  const killing = kill === "asking" || kill === "underway" || killed;
  const killSent = kill === "underway";
  useEffect(() => {
    if (killSent) leave();
  }, [killSent]);
  const grid = gridView(workspace, state, saved);
  const listedTab = (id: string) => workspace.tabs.find((each) => each.id === id);

  // The Tab New Tab opened shows once the Machine lists it; the grid stops waiting for it then.
  const arrived =
    (state.expecting !== null && state.expecting !== PENDING && listedTab(state.expecting)) || null;
  const showOpened = useEffectEvent((tab: Tab) => onOpened?.(tab));
  useEffect(() => {
    if (arrived === null) return;
    updateGrid((grid) => ({ ...grid, expecting: null }));
    showOpened(arrived);
  }, [arrived, updateGrid]);
  // A Tab the Machine answered with and then never lists, as one closed there at once, stops
  // holding its Worktree, which would show no Tab for as long.
  const unlisted =
    state.expecting !== null && state.expecting !== PENDING && arrived === null
      ? state.expecting
      : null;
  useEffect(() => {
    if (unlisted === null) return;
    const timer = setTimeout(
      () =>
        updateGrid((grid) => (grid.expecting === unlisted ? { ...grid, expecting: null } : grid)),
      UNLISTED_TAB_FOR,
    );
    return () => clearTimeout(timer);
  }, [unlisted, updateGrid]);

  const change = (next: (local: Local) => Local) =>
    setStored((all) => ({ ...all, [key]: next(all[key] ?? NO_LOCAL) }));

  // The split Pane to follow shows once the Machine lists it, once, and only over the view the
  // split came from: a person who moved on stays where they went.
  const following = local.following;
  useEffect(() => {
    followingNow.current = following;
  });
  const followed = (following && listedPane(workspace, following.tab, following.pane)) ?? null;
  const showSplit = useEffectEvent((pane: Pane | null) => {
    if (following === null || consumed.current === following) return;
    consumed.current = following;
    const shows =
      pane !== null &&
      following.generation === generation.current &&
      listedPane(workspace, following.tab, following.source) !== null &&
      stillShows(following.from, view);
    onSplit?.(shows ? pane : null, following);
  });
  const late = useEffectEvent(() => {
    if (following !== null && consumed.current !== following) onSplitLate?.(following);
  });
  const shows = following !== null && stillShows(following.from, view);
  useEffect(() => {
    if (following === null) return;
    const left = following.generation !== generation.current;
    if (followed !== null || !shows || left) return showSplit(followed);
    const timer = setTimeout(late, UNLISTED_FOR);
    return () => clearTimeout(timer);
  }, [following, followed, shows]);

  const run = <T extends CommandResult | NewTabResult | NewPaneResult>(
    failure: TabFailure,
    send: () => Promise<T>,
    after?: (result: T) => void,
  ): boolean => {
    if (underway(failure)) return false;
    const id = flightId(failure);
    const workspaceId = workspace.id;
    changeHere((current) =>
      current.failure && flightId(current.failure) === id
        ? {
            ...current,
            underway: toggled(current.underway, id, true),
            failure: null,
            expires: null,
          }
        : { ...current, underway: toggled(current.underway, id, true) },
    );
    void send().then((result) => {
      after?.(result);
      const failed = result.kind === "failed";
      answerCommand(
        machineId,
        workspaceId,
        id,
        failed ? failure : null,
        failed ? expiry(failure, Date.now()) : null,
      );
    });
    return true;
  };

  const opened = (result: NewTabResult) =>
    updateGrid((grid) =>
      result.kind === "done"
        ? { ...remember(grid, result.tab), expecting: result.tab }
        : { ...grid, expecting: null },
    );

  const sendCloseTab = (tab: Tab, asked: boolean) => {
    leaveView();
    markClosing(tab.id, true);
    run(
      { command: "close-tab", tab, asked },
      () => client.closeTab(machineId, workspace, tab, asked),
      (result) => result.kind === "failed" && markClosing(tab.id, false),
    );
  };
  const sendClosePane = (tab: Tab, pane: Pane, asked: boolean) => {
    leaveView();
    markClosing(pane.id, true);
    run(
      { command: "close-pane", tab, pane, asked },
      () => client.closePane(machineId, workspace, tab, pane, asked),
      (result) => result.kind === "failed" && markClosing(pane.id, false),
    );
  };

  const closeTab = (tab: Tab) => {
    const step = closeTabStep(workspace, tab);
    if (step === "kill") onKill();
    else if (step === "ask")
      change((current) => ({ ...current, alert: { kind: "close-tab", tab } }));
    else sendCloseTab(tab, false);
  };

  const closePane = (tab: Tab, pane: Pane) => {
    if (tab.panes.length === 1) return closeTab(tab);
    const step = closePaneStep(workspace, tab, pane);
    if (step === "ask") {
      change((current) => ({ ...current, alert: { kind: "close-pane", tab, pane } }));
    } else sendClosePane(tab, pane, false);
  };

  // `again`: Try Again, which the Machine may have done already with its answer lost. A tap is a
  // new command, even when it asks for what a lost one did.
  const newTabIn = (worktree: Worktree | null, again: boolean) =>
    run(
      { command: "new-tab", worktree },
      () => client.newTab(machineId, workspace, worktree, again),
      opened,
    );
  const newTab = () => newTabIn(grid.active, false);

  const newPane = (tab: Tab, source: Pane, side: SplitSide, again = false): number | null => {
    // The view the split comes from, which it follows from while that view still shows.
    const from =
      view !== null && view.tab === tab.id && (view.pane !== null || tab.panes.length === 1)
        ? view
        : null;
    const split =
      from === null
        ? null
        : { request: requests.current + 1, tab: tab.id, source: source.id, side, from };
    const asked = generation.current;
    const sent = run(
      { command: "new-pane", tab, source, side },
      () => client.newPane(machineId, workspace, tab, source, side, again),
      (result) => {
        if (split === null) return;
        const fresh =
          result.kind === "done" &&
          generation.current === asked &&
          listedPane(listedNow.current, tab.id, source.id) !== null;
        if (!fresh) return onSplit?.(null, split);
        change((current) => ({
          ...current,
          following: { ...split, pane: result.pane, generation: asked },
        }));
      },
    );
    if (!sent || split === null) return null;
    requests.current = split.request;
    onSplitSent?.(split);
    return split.request;
  };

  const pickWorktree = (worktree: Worktree, again = false) => {
    const picked = { ...state, picked: worktree.path, expecting: null };
    const hasTabs = gridView(workspace, picked).active?.path === worktree.path;
    if (hasTabs) return updateGrid((grid) => pick(grid, worktree.path));
    // Another New Tab is on its way; the grid keeps waiting for that one.
    if (underway({ command: "switch", worktree })) return;
    const before = state.picked;
    updateGrid((grid) => ({ ...pick(grid, worktree.path), expecting: PENDING }));
    run(
      { command: "switch", worktree },
      () => client.newTab(machineId, workspace, worktree, again),
      (result) =>
        result.kind === "done"
          ? opened(result)
          : // The grid goes back to the Worktree picked before, unless another was picked since.
            updateGrid((grid) => ({
              ...grid,
              picked: grid.picked === worktree.path ? before : grid.picked,
              expecting: null,
            })),
    );
  };

  const failure =
    commands.failure !== null && stillListed(workspace, commands.failure) ? commands.failure : null;

  // An alert asks about the Tab or Pane as it was then. Once that has gone or changed, or the
  // Machine has left, the alert closes, as its answer would act on something the person has not
  // seen.
  const alert = local.alert !== null && connected ? current(workspace, local.alert) : null;
  if (alert === null && local.alert !== null)
    change((stored) => (stored.alert === local.alert ? { ...stored, alert: null } : stored));
  const asking = (id: string) =>
    alert !== null && (alert.kind === "close-tab" ? alert.tab.id === id : alert.pane.id === id);
  const listed = (id: string) =>
    workspace.tabs.some((tab) => tab.id === id || tab.panes.some((pane) => pane.id === id));

  return {
    grid,
    alert,
    failure,
    closing: (id) => asking(id) || killing || (commands.closing.has(id) && listed(id)),
    asks: (tab, pane) =>
      (pane === undefined ? closeTabStep(workspace, tab) : closePaneStep(workspace, tab, pane)) !==
      "close",
    select: (tab) =>
      updateGrid((grid) => (grid.used[0] === tab.id ? grid : remember(grid, tab.id))),
    reveal: (tab) => updateGrid((grid) => revealed(workspace, grid, tab)),
    newTab,
    newPane: (tab, source, side) => newPane(tab, source, side),
    closeTab,
    closePane,
    pickWorktree,
    confirm() {
      if (alert === null) return;
      change((current) => ({ ...current, alert: null }));
      if (alert.kind === "close-tab") sendCloseTab(alert.tab, true);
      else sendClosePane(alert.tab, alert.pane, true);
    },
    cancel: () => change((current) => ({ ...current, alert: null })),
    leaveView,
    retry(shown) {
      // An earlier render's Try Again does nothing once the store no longer holds its refusal, as
      // after Cancel.
      const stored = readCommands(machineId, workspace.id);
      if (shown !== failure || stored.failure !== shown) return;
      // Past its time, sending it again could run it twice, so it goes and nothing is sent.
      if (expired(stored, Date.now())) {
        changeHere((current) => ({ ...current, failure: null, expires: null }));
        return;
      }
      // Nor while the Workspace as listed now leaves out what it names; it stays for when it is
      // listed again.
      const latest = listedNow.current;
      if (latest.id !== workspace.id || !stillListed(latest, shown)) return;
      changeHere((current) => ({ ...current, failure: null, expires: null }));
      switch (shown.command) {
        case "close-tab": {
          const tab = listedTab(shown.tab.id);
          if (tab === undefined) return;
          // What the person agreed to close is unchanged, so it closes without asking again. A
          // close nobody was asked about goes through the rules again, as the Tab may now ask.
          return shown.asked && tab.revision === shown.tab.revision
            ? sendCloseTab(tab, true)
            : closeTab(tab);
        }
        case "close-pane": {
          const tab = listedTab(shown.tab.id);
          const pane = tab?.panes.find((each) => each.id === shown.pane.id);
          if (tab === undefined || pane === undefined) return;
          return shown.asked && pane.revision === shown.pane.revision
            ? sendClosePane(tab, pane, true)
            : closePane(tab, pane);
        }
        case "new-tab":
          return newTabIn(shown.worktree, true);
        case "new-pane": {
          const tab = listedTab(shown.tab.id);
          // The same split, which the Machine may have run already, though Panes were added since.
          return tab && newPane(tab, shown.source, shown.side, true);
        }
        case "switch":
          return pickWorktree(shown.worktree, true);
      }
    },
    dismissFailure(shown) {
      changeHere((current) =>
        current.failure === shown ? { ...current, failure: null, expires: null } : current,
      );
    },
  };
}

/** The Pane `pane` of the Tab `tab` as `workspace` lists it, or `null`. */
function listedPane(workspace: Workspace, tab: string, pane: string): Pane | null {
  const listed = workspace.tabs.find((each) => each.id === tab);
  return listed?.panes.find((each) => each.id === pane) ?? null;
}

/** `state` with `tab` as the Tab used last. */
function remember(state: GridState, tab: string): GridState {
  return { ...state, used: [tab, ...state.used.filter((id) => id !== tab)] };
}

/**
 * How long after a New Tab or split goes unanswered its Try Again can still take the Machine's
 * answer to it, rather than send it a second time. It is the native edit journal's
 * `RECOVERED_FOR` (`modules/libspaceterm/rust/src/edits.rs`), which starts later than this does.
 */
const RECOVERABLE_FOR = 30 * 60 * 1000;

/** When Try Again of `failure`, refused at `now`, stops being safe; `null` for a close. */
function expiry(failure: TabFailure, now: number): number | null {
  // A close that ran leaves nothing to close again, and its failure goes with what it named.
  return failure.command === "close-tab" || failure.command === "close-pane"
    ? null
    : now + RECOVERABLE_FOR;
}

/** One command per target at a time. */
function flightId(failure: TabFailure): string {
  switch (failure.command) {
    case "close-tab":
      return `close-tab/${failure.tab.id}`;
    case "close-pane":
      return `close-pane/${failure.pane.id}`;
    case "new-pane":
      return `new-pane/${failure.tab.id}`;
    case "new-tab":
    case "switch":
      return "new-tab";
  }
}

/**
 * `alert` with the Tab or Pane as listed now, or `null` once it has gone or changed. A name is not
 * a change: a running program can retitle its Tab many times a second, so the alert keeps up with
 * the name rather than closing before the person can answer.
 */
function current(workspace: Workspace, alert: TabAlert): TabAlert | null {
  const tab = workspace.tabs.find((each) => each.id === alert.tab.id);
  if (tab === undefined || (alert.kind === "close-tab" && tab.revision !== alert.tab.revision))
    return null;
  if (alert.kind === "close-tab") return tab.name === alert.tab.name ? alert : { ...alert, tab };
  const pane = tab.panes.find((each) => each.id === alert.pane.id);
  if (pane === undefined || pane.revision !== alert.pane.revision) return null;
  return pane.name === alert.pane.name ? alert : { ...alert, tab, pane };
}

/** A refusal for a Tab or Pane that has gone offers nothing to try again. */
function stillListed(workspace: Workspace, failure: TabFailure): boolean {
  if (failure.command === "new-tab" || failure.command === "switch") {
    const { worktree } = failure;
    // A Tab for a Worktree that is gone would open in another, so its failure goes too.
    return (
      worktree === null ||
      (workspace.repository?.worktrees.some((each) => each.path === worktree.path) ?? false)
    );
  }
  if (!("tab" in failure)) return true;
  const tab = workspace.tabs.find((each) => each.id === failure.tab.id);
  if (tab === undefined) return false;
  // A split whose Pane is gone has nothing to split; if it ran, its Pane is listed already.
  if (failure.command === "new-pane")
    return tab.panes.some((each) => each.id === failure.source.id);
  return failure.command !== "close-pane" || tab.panes.some((each) => each.id === failure.pane.id);
}
