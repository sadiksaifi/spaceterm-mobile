import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  useRouter,
  type Href,
} from "expo-router";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { workspaceRows, type WorkspaceRow } from "@/features/home/model";
import { useRowAlerts, type RowAlerts } from "@/features/home/row-alerts";
import { newWorkspaceHref } from "@/features/new-workspace/entry";
import { useMachineClient, useMachines } from "@/shared/machines/client";
import type { Pane, SplitSide, Tab, Workspace, Worktree } from "@/shared/machines/model";

import {
  enteredInstantly,
  entersInstantly,
  takeAction,
  workspaceHref,
  type WorkspaceAction,
} from "./entry";
import { gridView, pick, type WorktreeChoice } from "./grid";
import { changeGridState, readGridState, useGridState } from "./grid-store";
import { killState, staleKill } from "./kill-state";
import { workspaceView, type WorkspaceView } from "./model";
import { settledView, shownView } from "./saved-view";
import { useSavedView, useSavedViews } from "./saved-views";
import { usePanePreviews, type Screens } from "./use-pane-previews";
import { useRemoveWorktree, type RemoveWorktree } from "./use-remove-worktree";
import { useTabCommands, type TabCommands } from "./use-tab-commands";
import { worktreeMenu, type WorktreeMenu } from "./worktree-menu";

/** How a Pane screen comes in: zoomed out of its tile, from a split's side, or at once. */
export type PaneEnter = "zoom" | "right" | "down" | "none";

export type WorkspaceSession = {
  machineId: string;
  workspaceId: string;
  view: Exclude<WorkspaceView, { kind: "gone" }>;
  /** The Workspaces Home lists, in its order, for the Workspaces sheet. */
  rows: readonly WorkspaceRow[];
  /** The Workspace on screen, as a row of Home. */
  row: WorkspaceRow;
  commands: TabCommands;
  alerts: RowAlerts;
  removal: RemoveWorktree;
  /** The last screens of the shown Tab's Panes, by Pane. */
  screens: Screens;
  /** The Tab the bar has selected, `null` while the active Worktree has none. */
  tab: Tab | null;
  /** The Pane whose screen is on top; `null` on the canvas. */
  zoomed: Pane | null;
  /** Split Right or Split Down waiting for the Pane to split, on the canvas. */
  picking: SplitSide | null;
  pickSplit: (side: SplitSide | null) => void;
  /**
   * Splits `source`. From a Pane screen, or a Tab of one Pane, the new Pane's screen comes in from
   * that side; on the canvas the canvas stays.
   */
  split: (source: Pane, side: SplitSide) => void;
  /** Selects `tab`; the selected Tab again zooms out of its Pane. */
  selectTab: (tab: Tab) => void;
  zoomOut: () => void;
  /** Where a tile zooms in to. */
  paneHref: (pane: Pane, enter?: PaneEnter) => Href;
  /** The Pane screens report themselves as they come on top; the canvas with `null`. */
  onShow: (pane: Pane | null) => void;
  switchTo: (row: WorkspaceRow) => void;
  /** The Worktree submenu of a Workspaces sheet row. */
  worktreeMenu: (row: WorkspaceRow) => WorktreeMenu | null;
  /** The Worktrees of a row, the active one checked. */
  worktreesOf: (row: WorkspaceRow) => readonly WorktreeChoice[];
  /** Absent while no connected Machine can take a new Workspace. */
  onNewWorkspace: (() => void) | undefined;
  onBack: () => void;
  onTryAgain: () => void;
  onMachineSettings: () => void;
};

const SessionContext = createContext<WorkspaceSession | null>(null);

/** The Workspace under the layout's header and bar, which its routes share. */
export function useWorkspace(): WorkspaceSession {
  const session = use(SessionContext);
  if (session === null) throw new Error("useWorkspace needs a WorkspaceProvider");
  return session;
}

type Params = { machineId: string; workspaceId: string };

/**
 * A Workspace as a layout: its Tabs, the selected Tab's canvas, and the Pane screens over it, or
 * its Machine's state while it is not connected. The Workspace opens as this device left it, and
 * every change of Tab or zoom is saved. Kill Workspace, or the Machine leaving, ends it.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { machineId, workspaceId } = useLocalSearchParams<Params>();
  const key = `${machineId}/${workspaceId}`;
  const snapshot = useMachines();
  const client = useMachineClient();
  const router = useRouter();
  const navigation = useNavigation();
  const views = useSavedViews();
  const saved = useSavedView(machineId, workspaceId);
  const [kept, setKept] = useState<Workspace | null>(null);
  const view = workspaceView(snapshot, machineId, workspaceId, kept);
  const shownWorkspace = view.kind === "gone" ? kept : view.workspace;
  // The Workspace as shown last, for a Machine that drops and keeps no list.
  if (view.kind !== "gone" && view.workspace !== kept) setKept(view.workspace);
  const workspace = shownWorkspace ?? EMPTY;
  const connected = view.kind === "tabs";

  // A Workspace that came in at once animates its way out again.
  useEffect(() => {
    if (!entersInstantly()) return;
    enteredInstantly();
    navigation.setOptions({ animation: "default" });
  }, [navigation]);

  const rows = workspaceRows(snapshot);
  const switchTo = (next: WorkspaceRow, action?: WorkspaceAction) =>
    router.replace(workspaceHref(next.machineId, next.workspace.id, { action, instant: true }));
  const alerts = useRowAlerts(
    {
      onGetDesktop: () => {},
      renameWorkspace: client.renameWorkspace,
      killWorkspace: client.killWorkspace,
      onNewTab: (rowMachine, rowWorkspace) => {
        if (rowMachine === machineId && rowWorkspace === workspaceId) return commands.newTab();
        const next = rows.find((each) => each.key === `${rowMachine}/${rowWorkspace}`);
        if (next !== undefined) switchTo(next, "new-tab");
      },
    },
    snapshot,
  );

  const row: WorkspaceRow | null =
    shownWorkspace === null
      ? null
      : (rows.find((each) => each.key === key) ?? {
          key,
          machineId,
          machineName: view.kind === "gone" ? "" : view.machine.name,
          workspace: shownWorkspace,
          connection: view.kind === "unreachable" ? view.state : "connected",
        });
  // A Kill alert from the Workspaces sheet may name another Workspace than this one.
  const stale = staleKill(alerts.alert, rows);
  const closeStaleKill = useEffectEvent(() => alerts.cancel());
  useEffect(() => {
    if (stale) closeStaleKill();
  }, [stale]);

  const [state] = useGridState(key);
  const [zoomed, setZoomed] = useState<Pane | null | undefined>(undefined);
  const [picking, setPicking] = useState<SplitSide | null>(null);

  const paneHref = (pane: Pane, enter: PaneEnter = "zoom"): Href => ({
    pathname: "/workspace/[machineId]/[workspaceId]/pane/[paneId]",
    params: { machineId, workspaceId, paneId: pane.id, ...(enter !== "zoom" && { enter }) },
  });

  const commands = useTabCommands({
    client,
    machineId,
    workspace,
    saved: saved.tab,
    onKill: () => row && alerts.handlers.onKillWorkspace?.(row),
    kill: killState(alerts, row, stale),
    connected,
    onOpened: (tab) => selectTab(tab),
    // The new Pane's screen comes in from the side it split to, in place of the Pane screen.
    onSplit: (_tab, pane, side) => {
      const href = paneHref(pane, side);
      if (zoomed) router.replace(href);
      else router.push(href);
    },
  });
  const shown = shownView(saved, commands.grid.tabs, state.used);
  const tab = shown.tab;

  // What was saved, less what no longer exists, with the Tab shown in place of a gone one.
  useEffect(() => {
    if (!connected) return;
    const next = settledView(saved, shown, workspace.tabs);
    if (next !== saved) views.set(machineId, workspaceId, next);
  });

  // The Pane screen on top follows the shown Tab's saved zoom: a change of Tab, or of Worktree,
  // goes to that Tab's zoomed Pane or its canvas at once. `heading` is where it is going.
  const heading = useRef<string | null | undefined>(undefined);
  const wanted = shown.pane?.id ?? null;
  const showing = zoomed === undefined ? undefined : (zoomed?.id ?? null);
  const showingTab =
    zoomed && workspace.tabs.find((each) => each.panes.some((pane) => pane.id === zoomed.id));
  const follow = useEffectEvent(() => {
    if (showing === undefined || !connected) return;
    if (showing === wanted) {
      heading.current = undefined;
      return;
    }
    // A Pane screen of the shown Tab leaves by itself once its Pane has gone.
    if (showingTab && showingTab.id === tab?.id) return;
    if (heading.current === wanted) return;
    heading.current = wanted;
    const target = shown.pane;
    if (showing === null) {
      if (target !== null) router.push(paneHref(target, "none"));
    } else if (target !== null) {
      router.replace(paneHref(target, "none"));
    } else {
      // The Pane screen goes at once: no transition says where the canvas came from.
      router.setParams({ enter: "none" });
      requestAnimationFrame(() => router.back());
    }
  });
  useEffect(() => follow(), [showing, wanted, tab?.id, connected]);

  const selectTab = (next: Tab) => {
    setPicking(null);
    if (next.id === tab?.id) {
      if (zoomed) router.back();
      return;
    }
    views.select(machineId, workspaceId, next.id);
    commands.select(next);
  };

  // New Tab, New Worktree, or Remove Worktree from another Workspace's menu, once the Tabs show.
  const [newWorktreeHref] = useState<Href>(() => ({
    pathname: "/new-worktree/[machineId]/[workspaceId]",
    params: { machineId, workspaceId },
  }));
  const removal = useRemoveWorktree({
    client,
    machineId,
    workspaceId,
    repository: shownWorkspace?.repository ?? null,
    active: commands.grid.active,
    connected,
  });
  const runAction = useEffectEvent(() => {
    const action = takeAction(key);
    if (action === "new-tab") commands.newTab();
    else if (action === "new-worktree") router.navigate(newWorktreeHref);
    else if (action === "remove-worktree") removal.start?.();
  });
  useEffect(() => {
    if (connected) runAction();
  }, [connected]);

  const focused = useIsFocused();
  const screens = usePanePreviews(
    client,
    machineId,
    tab?.panes.map((pane) => pane.id) ?? [],
    connected && focused,
  );

  // Kill Workspace, or the Machine leaving, ends the Workspace: Home shows without it. A
  // Workspace under another screen waits to be shown again.
  const gone = view.kind === "gone";
  useFocusEffect(
    useCallback(() => {
      if (gone) router.back();
    }, [gone, router]),
  );

  if (view.kind === "gone" || row === null) return null;

  const worktreesOf = (other: WorkspaceRow): readonly WorktreeChoice[] =>
    other.key === key
      ? commands.grid.worktrees
      : gridView(
          other.workspace,
          readGridState(other.key),
          views.get(other.machineId, other.workspace.id).tab,
        ).worktrees;

  const session: WorkspaceSession = {
    machineId,
    workspaceId,
    view,
    rows,
    row,
    commands,
    alerts,
    removal,
    screens,
    tab,
    zoomed: zoomed ?? null,
    picking: zoomed ? null : picking,
    pickSplit: setPicking,
    split: (source, side) => {
      setPicking(null);
      if (tab === null) return;
      commands.newPane(tab, source, side, zoomed !== null || tab.panes.length === 1);
    },
    selectTab,
    zoomOut: () => {
      if (zoomed) router.back();
    },
    paneHref,
    onShow: (pane) => {
      setZoomed(pane);
      // The canvas shows first as the Workspace comes in, under the Pane it then restores.
      if (pane === null && zoomed === undefined) return;
      const owner =
        pane === null
          ? tab
          : (workspace.tabs.find((each) => each.panes.some(({ id }) => id === pane.id)) ?? null);
      if (owner !== null) views.zoom(machineId, workspaceId, owner.id, pane?.id ?? null);
    },
    switchTo: (next) => {
      if (next.key !== key) switchTo(next);
    },
    worktreeMenu: (other) =>
      worktreeMenu(other, worktreesOf(other), {
        onPick: (worktree: Worktree) => {
          if (other.key === key) return commands.pickWorktree(worktree);
          changeGridState(other.key, (grid) => pick(grid, worktree.path));
          switchTo(other);
        },
        onNewWorktree:
          other.key === key
            ? () => router.navigate(newWorktreeHref)
            : () => switchTo(other, "new-worktree"),
        onRemoveWorktree:
          other.key === key ? removal.start : () => switchTo(other, "remove-worktree"),
      }),
    worktreesOf,
    onNewWorkspace: (() => {
      const href = newWorkspaceHref(snapshot);
      return href === null ? undefined : () => router.navigate(href);
    })(),
    onBack: () => router.back(),
    onTryAgain: () => void client.connect(machineId),
    onMachineSettings: () =>
      router.navigate({ pathname: "/settings/machines/[machineId]", params: { machineId } }),
  };

  return <SessionContext value={session}>{children}</SessionContext>;
}

/** Stands in while the Workspace is gone, until the layout leaves. */
const EMPTY: Workspace = {
  id: "",
  name: "",
  directory: "",
  terminalSessions: 0,
  tabs: [],
  repository: null,
};
