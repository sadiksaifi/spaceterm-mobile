import type { Pane, Tab, Workspace, Worktree } from "@/shared/machines/model";

/** What this device remembers about one Workspace's Tabs while the app runs. */
export type GridState = {
  /** The Worktree the person picked, by path. */
  picked: string | null;
  /**
   * How many times the person picked a Worktree, so a change that waits on the Machine sees a
   * pick even when it came back to the Worktree picked before.
   */
  picks: number;
  /**
   * A Tab this device opened that the Machine has not listed yet. It keeps the picked Worktree
   * showing while that Worktree has no Tab. `useTabCommands` lets go of it when the Tab is listed,
   * or is still not listed some time after the Machine's answer.
   */
  expecting: string | null;
  /**
   * When `expecting` stops holding its Worktree: `UNLISTED_TAB_FOR` after the Machine answered with
   * it. `null` before that answer, and with no Tab expected. A time of day, so the wait is as long
   * whether the Workspace shows meanwhile or not.
   */
  until: number | null;
  /** Tab ids, the one used last first. */
  used: readonly string[];
};

export const NO_GRID_STATE: GridState = {
  picked: null,
  picks: 0,
  expecting: null,
  until: null,
  used: [],
};

/**
 * How long after the Machine's answer a new Tab may go unlisted and still keep its Worktree
 * showing. A Tab closed on the Machine before this device saw it is never listed: past this, the
 * Workspace shows a Worktree that has Tabs.
 */
export const UNLISTED_TAB_FOR = 5000;

/** `state` expecting `tab`, which the Machine answered with at `now`. */
export function expectingTab(state: GridState, tab: string, now: number): GridState {
  return { ...state, expecting: tab, until: now + UNLISTED_TAB_FOR };
}

/** `state` expecting no Tab. */
export function expectingNone(state: GridState): GridState {
  return state.expecting === null && state.until === null
    ? state
    : { ...state, expecting: null, until: null };
}

/** `state` at `now`: itself, or without the Tab it expected once that Tab's time is past. */
export function unexpired(state: GridState, now: number): GridState {
  return state.until !== null && now >= state.until ? expectingNone(state) : state;
}

/** `state` with the Worktree at `path` picked by the person. */
export function pick(state: GridState, path: string): GridState {
  return { ...state, picked: path, picks: state.picks + 1 };
}

export type WorktreeChoice = { worktree: Worktree; active: boolean };

export type GridView = {
  /** The Tabs of the active Worktree, in the order the Machine keeps them. */
  tabs: readonly Tab[];
  /** The Worktrees of the Workspace's repository, empty outside one. */
  worktrees: readonly WorktreeChoice[];
  active: Worktree | null;
};

/**
 * The Tabs the Workspace shows. In a repository they are the active Worktree's: the one the
 * person picked, while it has Tabs or one is on its way; else the one whose Tab was used last,
 * or, before any this run, the Tab `saved` as selected; else the first Tab's. A Tab whose Worktree
 * Git no longer lists counts as the Main Worktree's.
 */
export function gridView(
  workspace: Workspace,
  state: GridState,
  saved: string | null = null,
): GridView {
  const { tabs, repository } = workspace;
  if (repository === null || repository.worktrees.length === 0) {
    return { tabs, worktrees: [], active: null };
  }
  const listed = repository.worktrees;
  const worktreeOf = (tab: Tab) => worktreeIn(listed, tab);
  const picked = listed.find((worktree) => worktree.path === state.picked);
  const lastUsed = (state.used.length > 0 ? state.used : saved === null ? [] : [saved])
    .map((id) => tabs.find((tab) => tab.id === id))
    .find((tab) => tab !== undefined);
  const active =
    (picked &&
      (state.expecting !== null || tabs.some((tab) => worktreeOf(tab) === picked)) &&
      picked) ||
    (lastUsed && worktreeOf(lastUsed)) ||
    (tabs[0] && worktreeOf(tabs[0])) ||
    listed[0];
  return {
    tabs: tabs.filter((tab) => worktreeOf(tab) === active),
    worktrees: listed.map((worktree) => ({ worktree, active: worktree === active })),
    active,
  };
}

/** The Worktree among `listed`, which has one or more, that `tab` counts as being in. */
function worktreeIn(listed: readonly Worktree[], tab: Tab): Worktree {
  return listed.find((worktree) => worktree.path === tab.worktree) ?? listed[0];
}

/**
 * `state` with `tab` shown, as a link to one of its Panes asks: used last, and its Worktree picked
 * when the Workspace would show another one's Tabs. Returns `state` itself when nothing changes.
 */
export function revealed(workspace: Workspace, state: GridState, tab: Tab): GridState {
  const next = state.used[0] === tab.id ? state : used(state, tab);
  const { repository } = workspace;
  if (repository === null || repository.worktrees.length === 0) return next;
  if (gridView(workspace, next).tabs.some((each) => each.id === tab.id)) return next;
  return pick(next, worktreeIn(repository.worktrees, tab).path);
}

/**
 * `state` without the Tabs `tabs` no longer lists, or itself when it names none. The Tab New Tab
 * opened stays while the Machine has yet to list it.
 */
export function listedState(state: GridState, tabs: readonly Tab[]): GridState {
  const used = state.used.filter(
    (id) => id === state.expecting || tabs.some((tab) => tab.id === id),
  );
  return used.length === state.used.length ? state : { ...state, used };
}

/** `state` after the person used `tab`. */
export function used(state: GridState, tab: Tab): GridState {
  return { ...state, used: [tab.id, ...state.used.filter((id) => id !== tab.id)] };
}

/**
 * What a close does first: close at once, ask, or ask to Kill Workspace because the Workspace
 * would be left with no Tab. It asks when a Pane runs a command or another device controls it.
 */
export type CloseStep = "close" | "ask" | "kill";

export function closeTabStep(workspace: Workspace, tab: Tab): CloseStep {
  if (workspace.tabs.length === 1) return "kill";
  return tab.panes.some(asks) ? "ask" : "close";
}

/** Closing a Tab's last Pane closes the Tab. */
export function closePaneStep(workspace: Workspace, tab: Tab, pane: Pane): CloseStep {
  if (tab.panes.length === 1) return closeTabStep(workspace, tab);
  return asks(pane) ? "ask" : "close";
}

function asks(pane: Pane): boolean {
  return pane.running || pane.controlledElsewhere;
}
