import {
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  useRoute,
  useRouter,
  type Href,
  type NativeStackNavigationProp,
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
import { BackHandler } from "react-native";

import { workspaceRows, type WorkspaceRow } from "@/features/home/model";
import { useRowAlerts, type RowAlerts } from "@/features/home/row-alerts";
import { newWorkspaceHref } from "@/features/new-workspace/entry";
import { useMachineClient, useMachines } from "@/shared/machines/client";
import type { Pane, SplitSide, Tab, Workspace, Worktree } from "@/shared/machines/model";

import {
  enteredInstantly,
  entersInstantly,
  restoredPane,
  takeAction,
  WORKSPACE_ROUTE,
  workspaceHref,
  type WorkspaceAction,
} from "./entry";
import { useContentSlide } from "./content-slide";
import { gridView, type WorktreeChoice } from "./grid";
import { readGridState, useGridState } from "./grid-store";
import { killState, staleKill } from "./kill-state";
import { workspaceView, type WorkspaceView } from "./model";
import { settledView, shownView } from "./saved-view";
import { useSavedView, useSavedViews } from "./saved-views";
import { usePanePreviews, type Screens } from "./use-pane-previews";
import { useRemoveWorktree, type RemoveWorktree } from "./use-remove-worktree";
import { stillShows, useTabCommands, type SplitView, type TabCommands } from "./use-tab-commands";
import { workspaceSlide } from "./slide";
import { worktreeMenu, type WorktreeMenu } from "./worktree-menu";
import { zoomStep } from "./zoom-step";

/** How a Pane screen comes in: zoomed out of its tile, from a split's side, faded in, or at once. */
export type PaneEnter = "zoom" | "right" | "down" | "fade" | "none";

/**
 * A Pane screen on top, which leaves for the canvas when told to: animated, or at once. `pane` is
 * `null` for a Pane the Machine stopped listing before its screen came on top.
 */
export type ShownPane = { id: string; pane: Pane | null; leave: (animated: boolean) => void };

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
  /** The last screens of the Workspace's Panes, by Pane. */
  screens: Screens;
  /** The Tab the bar has selected, `null` while the active Worktree has none. */
  tab: Tab | null;
  /**
   * The Pane the shown Tab is zoomed into, whose screen is on top or on its way; `null` on the
   * canvas, and while the Machine is not connected. The header and bar follow it, so they change
   * with the selected Tab rather than once its screen arrives.
   */
  zoomed: Pane | null;
  /**
   * The Pane whose screen is on its way while the canvas is on top, as a Tab zoomed into it is
   * selected. The canvas shows that screen meanwhile, never its tiles, so the Pane screen's
   * arrival does not show.
   */
  ahead: Pane | null;
  /** Whether the Workspaces sheet is open over the Workspace. */
  sheet: boolean;
  /** Opens the Workspaces sheet, which ends a pending split. */
  openWorkspaces: () => void;
  closeWorkspaces: () => void;
  /** The Workspaces sheet has gone down, which a switch to another Workspace waits for. */
  sheetGone: () => void;
  /** Split Right or Split Down waiting for the Pane to split, on the canvas. */
  picking: SplitSide | null;
  pickSplit: (side: SplitSide | null) => void;
  /**
   * Splits `source`. From a Pane screen, or a Tab of one Pane, the new Pane's screen comes in from
   * that side; on the canvas the canvas stays.
   */
  split: (source: Pane, side: SplitSide) => void;
  /** Selects `tab`; the selected Tab again zooms out of its Pane. Either ends a pending split. */
  selectTab: (tab: Tab) => void;
  /** Ends a pending split, and zooms out of the Pane on screen. */
  zoomOut: () => void;
  /** Where a tile zooms in to. */
  paneHref: (pane: Pane, enter?: PaneEnter) => Href;
  /**
   * The Pane screens report themselves as they come on top; the canvas with `null`. The Workspace
   * alone decides when a Pane screen leaves.
   */
  onShow: (shown: ShownPane | null) => void;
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
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const views = useSavedViews();
  const saved = useSavedView(machineId, workspaceId);
  const [kept, setKept] = useState<Workspace | null>(null);
  const view = workspaceView(snapshot, machineId, workspaceId, kept);
  const shownWorkspace = view.kind === "gone" ? kept : view.workspace;
  // The Workspace as shown last, for a Machine that drops and keeps no list.
  if (view.kind !== "gone" && view.workspace !== kept) setKept(view.workspace);
  const workspace = shownWorkspace ?? EMPTY;
  const connected = view.kind === "tabs";

  // A Workspace that came in at once animates its way out again, once it is in: set any sooner,
  // the transition would reach the native stack before the switch and slide it in.
  useEffect(() => {
    if (!entersInstantly()) return;
    return navigation.addListener("transitionEnd", () => {
      if (!entersInstantly()) return;
      enteredInstantly();
      navigation.setOptions({ animation: "default" });
    });
  }, [navigation]);

  const rows = workspaceRows(snapshot);
  // Another Workspace takes this one's place on the app's stack, with its own layout, so it runs
  // its action as it comes in and Back leaves it for Home. A link would open it inside this
  // Workspace's stack, over its canvas and any Pane screen. It comes in as it was left, on its
  // zoomed Pane's screen if it had one. This Workspace presents the Workspaces sheet, so the
  // switch waits for the sheet to go down first; replaced under it, the sheet would go with it.
  // A sheet takes one switch, the first asked of it, and drops it if this Workspace leaves.
  const route = useRoute();
  const sheetUp = useRef(false);
  const pending = useRef<{ next: WorkspaceRow; action?: WorkspaceAction } | null>(null);
  useEffect(
    () => () => {
      pending.current = null;
    },
    [],
  );
  // The next Workspace's content slides in from where the sheet lists it, below this one or above.
  const slide = useContentSlide();
  const replaceWith = (next: WorkspaceRow, action?: WorkspaceAction) =>
    slide.leave(
      workspaceSlide(
        rows.map((each) => each.key),
        key,
        next.key,
      ),
      () => replaceNow(next, action),
    );
  const replaceNow = (
    { machineId: nextMachine, workspace: { id: nextId } }: WorkspaceRow,
    action?: WorkspaceAction,
  ): boolean => {
    // What is listed as the sheet goes, not as it was picked: a Workspace gone meanwhile would
    // replace this one only to leave for Home.
    const now = client.getSnapshot();
    if (workspaceView(now, nextMachine, nextId, null).kind === "gone") return false;
    // This Workspace's own place on the app's stack, which another screen may be on top of by now.
    const stack = navigation.getState();
    if (stack === undefined || !stack.routes.some((each) => each.key === route.key)) return false;
    const pane = restoredPane(now, nextMachine, nextId, views.get(nextMachine, nextId));
    const href = workspaceHref(nextMachine, nextId, { action, instant: true, pane });
    navigation.dispatch({
      type: "REPLACE",
      payload: { name: WORKSPACE_ROUTE, params: { machineId: nextMachine, workspaceId: nextId } },
      source: route.key,
      target: stack.key,
    });
    // Before its stack mounts, the link puts the Pane screen over its canvas; once mounted, it
    // would push the Pane over the canvas showing. A link to the Workspace while this one is on
    // top would open inside this one, so the replace goes first.
    if (pane !== null && action === undefined) router.navigate(href, { withAnchor: true });
    return true;
  };
  const switchTo = (next: WorkspaceRow, action?: WorkspaceAction) => {
    if (!sheetUp.current) return replaceWith(next, action);
    if (pending.current !== null) return;
    pending.current = { next, action };
    sheetNow.current = false;
    setSheet(false);
  };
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
  const [zoomed, setZoomed] = useState<ShownPane | null | undefined>(undefined);
  // Split Right or Split Down waiting for a Pane, on the canvas of the Tab it started on.
  const [picking, setPicking] = useState<{ tab: string; side: SplitSide } | null>(null);
  const [sheet, setSheet] = useState(false);
  // The Pane screen on top and the sheet as of the last event, not the last render, for a split
  // that answers after the person moved on.
  const showingNow = useRef<ShownPane | null | undefined>(undefined);
  const sheetNow = useRef(false);
  // Whether the Workspace route is on top: not under Settings, a New Worktree, or another screen.
  const focused = useIsFocused();
  // What the Workspace shows. The commands below read the same view of the Tabs.
  const shown = shownView(saved, gridView(workspace, state, saved.tab).tabs);
  const tab = shown.tab;
  // A pending split ends once its canvas is gone: its Tab closed, was left, or has one Pane, or the
  // Machine is no longer connected.
  if (picking !== null && (!connected || tab?.id !== picking.tab || tab.panes.length < 2)) {
    setPicking(null);
  }
  const splitView: SplitView | null =
    focused && !sheet && tab !== null ? { tab: tab.id, pane: zoomed?.id ?? null } : null;
  // What the Workspace shows at this moment: the Tab saved as selected now, which a Tab opened
  // since this render may be, and the Pane screen on top now. `null` under a sheet or a screen.
  const viewNow = (): SplitView | null => {
    if (sheetNow.current || !navigation.isFocused()) return null;
    const saved = views.get(machineId, workspaceId);
    const selected = shownView(saved, gridView(workspace, readGridState(key), saved.tab).tabs).tab;
    return selected && { tab: selected.id, pane: showingNow.current?.id ?? null };
  };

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
    onSplit: (_tab, pane, side, from) => {
      if (!stillShows(from, viewNow())) return;
      const href = paneHref(pane, side);
      if (zoomed) router.replace(href);
      else router.push(href);
    },
    view: splitView,
  });

  // What was saved, less what no longer exists, with the Tab shown in place of a gone one. It
  // settles the view saved now, which a Tab just opened may have changed since this render.
  // Under another screen it waits, and settles again once the Workspace is on top.
  useEffect(() => {
    if (!connected || !focused) return;
    const visible = commands.grid.tabs;
    views.update(machineId, workspaceId, (current) =>
      settledView(current, shownView(current, visible), workspace.tabs),
    );
  });

  // The Pane screens follow the shown Tab's saved zoom: a change of Tab or of Worktree, or the
  // zoomed Pane closing, goes to that Tab's zoomed Pane or its canvas at once. This is the one
  // place a Pane screen is told to leave. `heading` is where the last step went. Under another
  // screen, as Machine Settings opened from the Machine's state, it waits until the Workspace is on
  // top again, so it never replaces that screen.
  const heading = useRef<string | null | undefined>(undefined);
  const wanted = shown.pane;
  const showing = zoomed === undefined ? undefined : (zoomed?.id ?? null);
  const follow = useEffectEvent(() => {
    if (showing === undefined || !connected || !navigation.isFocused()) return;
    if (showing === (wanted?.id ?? null)) {
      heading.current = undefined;
      return;
    }
    const step = zoomStep(showing, wanted, heading.current);
    if (step.kind === "stay") return;
    heading.current = wanted?.id ?? null;
    // The screen on top shows the Pane already, so the new screen fades in over it and its late
    // first frame does not show.
    if (step.kind === "push") router.push(paneHref(step.pane, "fade"));
    else if (step.kind === "replace") router.replace(paneHref(step.pane, "fade"));
    // No transition says where the canvas came from, so the Pane screen fades out over it.
    else zoomed?.leave(false);
  });
  useEffect(() => follow(), [showing, wanted?.id, connected, focused]);

  const selectTab = (next: Tab) => {
    setPicking(null);
    if (next.id === tab?.id) {
      zoomed?.leave(true);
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
    else if (action !== null) {
      const worktree = workspace.repository?.worktrees.find(({ path }) => path === action.path);
      if (worktree !== undefined) commands.pickWorktree(worktree);
    }
  });
  useEffect(() => {
    if (connected) runAction();
  }, [connected]);

  const screens = usePanePreviews(
    client,
    machineId,
    tab?.panes.map((pane) => pane.id) ?? [],
    connected && focused,
    workspace.tabs.flatMap((each) => each.panes.map((pane) => pane.id)),
  );

  // Kill Workspace, or the Machine leaving, ends the Workspace: Home shows without it. A
  // Workspace under another screen waits to be shown again.
  const gone = view.kind === "gone";
  useFocusEffect(
    useCallback(() => {
      if (gone) navigation.goBack();
    }, [gone, navigation]),
  );

  // While the Machine's state covers a Pane screen, Android's Back button and gesture leave the
  // Workspace as the header's Back does, rather than pop the covered Pane screen and its saved zoom.
  const covered = !connected && focused && !sheet && zoomed != null;
  useEffect(() => {
    if (!covered) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      navigation.goBack();
      return true;
    });
    return () => subscription.remove();
  }, [covered, navigation]);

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
    // The Machine's state covers a Pane screen too, so the header names the Workspace then.
    zoomed: connected ? wanted : null,
    ahead: connected && showing == null ? wanted : null,
    picking: zoomed ? null : (picking?.side ?? null),
    sheet,
    openWorkspaces: () => {
      setPicking(null);
      sheetNow.current = true;
      sheetUp.current = true;
      setSheet(true);
    },
    sheetGone: () => {
      sheetUp.current = false;
      const switching = pending.current;
      pending.current = null;
      if (switching !== null) replaceWith(switching.next, switching.action);
    },
    closeWorkspaces: () => {
      sheetNow.current = false;
      setSheet(false);
    },
    pickSplit: (side) => setPicking(side !== null && tab !== null ? { tab: tab.id, side } : null),
    split: (source, side) => {
      setPicking(null);
      if (tab !== null) commands.newPane(tab, source, side);
    },
    selectTab,
    zoomOut: () => {
      setPicking(null);
      zoomed?.leave(true);
    },
    paneHref,
    onShow: (next) => {
      showingNow.current = next;
      setZoomed(next);
      // The canvas shows first as the Workspace comes in, under the Pane it then restores.
      if (next === null && zoomed === undefined) return;
      // A Pane no longer listed is not saved: the Workspace takes its screen away.
      const owner =
        next === null
          ? tab
          : (workspace.tabs.find((each) => each.panes.some(({ id }) => id === next.id)) ?? null);
      if (owner !== null) views.zoom(machineId, workspaceId, owner.id, next?.id ?? null);
    },
    switchTo: (next) => {
      if (next.key !== key) switchTo(next);
    },
    worktreeMenu: (other) =>
      worktreeMenu(other, worktreesOf(other), {
        onPick: (worktree: Worktree) => {
          if (other.key === key) return commands.pickWorktree(worktree);
          switchTo(other, { kind: "pick-worktree", path: worktree.path });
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
    // The Workspace leaves the app's stack whole, with any Pane screen in it, and its saved zoom
    // stays. Back from inside would pop a Pane screen the Machine's state covers.
    onBack: () => navigation.goBack(),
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
