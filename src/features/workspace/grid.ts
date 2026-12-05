import type { Pane, Tab, Workspace } from "@/shared/machines/model";

/** What this device remembers about one Workspace's Tabs while the app runs. */
export type GridState = {
  /**
   * A Tab this device opened that the Machine has not listed yet, which shows once it is listed.
   * `useTabCommands` lets go of it then, or when it is still not listed some time after the
   * Machine's answer.
   */
  expecting: string | null;
  /**
   * When `expecting` is let go: `UNLISTED_TAB_FOR` after the Machine answered with it. `null`
   * before that answer, and with no Tab expected. A time of day, so the wait is as long whether
   * the Workspace shows meanwhile or not.
   */
  until: number | null;
  /** Tab ids, the one used last first. */
  used: readonly string[];
};

export const NO_GRID_STATE: GridState = { expecting: null, until: null, used: [] };

/**
 * How long after the Machine's answer a new Tab may go unlisted and still be expected. A Tab closed
 * on the Machine before this device saw it is never listed.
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
 * would be left with no Tab. It asks when a Pane runs a command.
 */
export type CloseStep = "close" | "ask" | "kill";

export function closeTabStep(workspace: Workspace, tab: Tab): CloseStep {
  if (workspace.tabs.length === 1) return "kill";
  return tab.panes.some((pane) => pane.running) ? "ask" : "close";
}

/** Closing a Tab's last Pane closes the Tab. */
export function closePaneStep(workspace: Workspace, tab: Tab, pane: Pane): CloseStep {
  if (tab.panes.length === 1) return closeTabStep(workspace, tab);
  return pane.running ? "ask" : "close";
}
