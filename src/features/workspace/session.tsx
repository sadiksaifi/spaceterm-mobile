import {
  useFocusEffect,
  useIsFocused,
  useNavigation,
  usePreventRemove,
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
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState, BackHandler, useWindowDimensions } from "react-native";

import { listedRows, listEntries } from "@/features/home/groups";
import { workspaceRows, type WorkspaceRow } from "@/features/home/model";
import { useRowAlerts, type RowAlerts } from "@/features/home/row-alerts";
import { newWorkspaceHref } from "@/features/new-workspace/entry";
import { useMachineClient, useMachines } from "@/shared/machines/client";
import type { Pane, SplitSide, Tab, Workspace } from "@/shared/machines/model";

import { askAction, takeAction, takeSwitch, useSwitchesAsked, type WorkspaceAction } from "./entry";
import { namedTiles, previewRoom, type Size } from "./canvas";
import { useContentSlide } from "./content-slide";
import { headerText, type HeaderText } from "./frame-model";
import { cancelGrowth, dropGrownCover } from "./growing-pane";
import { killState, staleKill } from "./kill-state";
import { splitOf } from "./layout";
import { usePaneNameBand } from "./pane-name";
import { workspaceView, type WorkspaceView } from "./model";
import { settledView, shownView } from "./saved-view";
import { useSavedView, useSavedViews } from "./saved-views";
import { previewSize } from "./snapshot";
import { useTerminalFontSize } from "./terminal";
import { readAhead, usePanePreviews, useTilesShown, type Screens } from "./use-pane-previews";
import { useRemoveWorktree, type RemoveWorktree } from "./use-remove-worktree";
import { stillShows, useTabCommands, type SplitView, type TabCommands } from "./use-tab-commands";
import { tabSlide, workspaceSlide } from "./slide";
import { worktreeMenu, type WorktreeMenu } from "./worktree-menu";
import { zoomStep } from "./zoom-step";

/** How a Pane screen comes in: zoomed in from its tile, from a split's side, faded in, or at once. */
export type PaneEnter = "zoom" | "right" | "down" | "fade" | "none";

/**
 * A Pane screen on top, which leaves for the canvas when told to: animated, or at once. `pane` is
 * `null` for a Pane the Machine does not list as its screen comes on top: one it stopped listing,
 * or one a link names before the Machine has listed anything. `zooms` says the screen grows out of
 * its tile, which the system may start some time after the screen is on top here. `out` is what
 * moves the screen away on Zoom Out and reports it: the system's transition, by the canvas's own
 * screen, or the stage's picture, by `paneMoved`.
 */
export type ShownPane = {
  id: string;
  pane: Pane | null;
  zooms: boolean;
  /** Whether the screen slides in from the side its Pane split to. */
  slides: boolean;
  out: "system" | "stage";
  leave: (animated: boolean) => void;
};

export type WorkspaceSession = {
  machineId: string;
  workspaceId: string;
  view: Exclude<WorkspaceView, { kind: "gone" | "awaited" }>;
  /** The Workspaces Home lists, in its order, for the Workspaces sheet. */
  rows: readonly WorkspaceRow[];
  /** The Workspace on screen, as a row of Home. */
  row: WorkspaceRow;
  commands: TabCommands;
  alerts: RowAlerts;
  removal: RemoveWorktree;
  /** The last screens of the Workspace's Panes, by Pane. */
  screens: Screens;
  /**
   * The canvas tells the Panes whose tiles are on screen, which the next read of `screens` asks
   * for first.
   */
  tilesShown: (panes: ReadonlySet<string>, window: Size) => void;
  /**
   * Each canvas tells, by its own id, its Tab as it mounts, the height of the space under its tiles
   * for their names, which the cards' screens are sized by, once it has laid out the Tab and each
   * time that space changes, and `null` as it goes.
   */
  bandShown: (canvas: string, shown: { tab: string; height: number | null } | null) => void;
  /** The Tab the bar has selected, `null` while the Workspace has none. */
  tab: Tab | null;
  /**
   * The Pane the canvas shows on the whole page: a Tab's only Pane, or the Pane a split of that Tab
   * came from, until the new Pane's screen has come all the way in over it. `null` for a canvas
   * of tiles.
   */
  only: Pane | null;
  /**
   * The Pane the shown Tab is zoomed into, whose screen is on top or on its way; `null` on the
   * canvas, and while the Machine is not connected.
   */
  zoomed: Pane | null;
  /**
   * The Pane whose screen is on top, whatever the Machine's state, as the screen its cover goes
   * over; `null` on the canvas.
   */
  onTop: string | null;
  /**
   * The Pane the header names, with Zoom Out in place of Back: `zoomed`, from the moment its
   * screen starts to grow out of its tile until its screen starts back into it. A Tab selected
   * zoomed into a Pane names it at once, with the Tab. `null` on the canvas, and while the
   * Machine is not connected.
   */
  named: Pane | null;
  /** What the header keeps saying while a Workspace picked in the sheet has yet to slide in. */
  headerLeft: HeaderText | null;
  /**
   * Whether Back and the swipe back do nothing: from a tap that zooms in until its Pane screen
   * starts to move, from Zoom Out until the screen starts out, and while a swipe holds the screen,
   * until the finger lifts.
   */
  backHeld: boolean;
  /**
   * The Pane whose screen is on its way while the canvas is on top, as a Tab zoomed into it is
   * selected. The canvas shows that screen meanwhile, never its tiles, so the Pane screen's
   * arrival does not show.
   */
  ahead: Pane | null;
  /**
   * The Pane whose screen has come all the way in over the canvas, `null` on the canvas and while
   * a screen is on its way. Under it the canvas draws its tiles, with that Pane's in view, ready
   * for Zoom Out.
   */
  settled: string | null;
  /**
   * Whether a swipe has the Pane screen on top: under the finger, or let go and on its way out.
   * The screen moves over the canvas as the canvas shows then, so the canvas stays as it is.
   */
  swiping: boolean;
  /** Whether the Workspaces sheet is open over the Workspace. */
  sheet: boolean;
  /** Opens the Workspaces sheet, which ends a pending split. */
  openWorkspaces: () => void;
  closeWorkspaces: () => void;
  /** The Workspaces sheet has gone down: opened again, it takes a switch again. */
  sheetGone: () => void;
  /** Split Right or Split Down waiting for the Pane to split, on the canvas. */
  picking: SplitSide | null;
  pickSplit: (side: SplitSide | null) => void;
  /**
   * Whether `source` can be split now: the Machine is connected, and no close of the Pane or of
   * the shown Tab is under way. Every control that splits is off without it.
   */
  canSplit: (source: Pane) => boolean;
  /**
   * Splits `source`, if it can be split. From a Pane screen, or a Tab of one Pane, the new Pane's
   * screen comes in from that side; on the canvas the canvas stays.
   */
  split: (source: Pane, side: SplitSide) => void;
  /**
   * Switches to the bar's Tab of `id`, which slides in from the side its pill is on. The selected
   * Tab stays as it is, and a switch away from it that has yet to happen does not. Either ends a
   * pending split.
   */
  switchTab: (id: string) => void;
  /**
   * A tap on the pill of the Tab `id` while the bar showed it selected: Zoom Out, if it is the
   * selected Tab. The bar shows a Tab selected from the tap on its pill, before the Workspace
   * has switched to it.
   */
  reselectTab: (id: string) => void;
  /** Ends a pending split, and zooms out of the Pane on screen. */
  zoomOut: () => void;
  /** Where a tile zooms in to. */
  paneHref: (pane: Pane, enter?: PaneEnter) => Href;
  /**
   * The Pane screens report themselves as they come on top; the canvas with `null`. The Workspace
   * alone decides when a Pane screen leaves.
   */
  onShow: (shown: ShownPane | null) => void;
  /** The screen of the Pane `id` has started in. */
  paneMoving: (id: string) => void;
  /** The screen of the Pane `id` has come all the way in. */
  paneIn: (id: string) => void;
  /** The stage's picture of a Pane screen has started to leave, or will not. */
  paneMoved: () => void;
  /** The canvas's screen has started back on top, as a Pane screen starts to leave. */
  canvasBack: () => void;
  /** The canvas's screen has come all the way back on top. */
  canvasIn: () => void;
  /**
   * A swipe from the left edge takes the Pane screen on top away, `moving`; let go short, it
   * starts the screen `back`; let go far enough, the screen is `gone`. Unlike Zoom Out, the
   * Workspace learns of it from the screen as it moves. The header names the Workspace from the
   * swipe's start until the screen is back, and Back is held until the finger lifts. A screen
   * that is `gone` leaves its stack as the finger lifts, and the stack says so a moment later:
   * Back shows meanwhile, and nothing else changes.
   */
  swipe: (phase: "moving" | "back" | "gone") => void;
  switchTo: (row: WorkspaceRow) => void;
  /**
   * The Workspaces as the Workspaces sheet lists them now, Grouped or as search results. A
   * Workspace picked from it, or from a row's menu in it, slides in from where it sits there.
   */
  listedAs: (rows: readonly WorkspaceRow[]) => void;
  /** The Worktree items of a Workspaces sheet row's menu. */
  worktreeMenu: (row: WorkspaceRow) => WorktreeMenu | null;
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

/** A Pane screen a swipe took away, and the Tab it showed in. */
type SwipedOut = { machineId: string; workspaceId: string; tab: string; pane: string };

/** Zooms the Tab of `out` out of its Pane, unless the Tab has zoomed elsewhere since. */
function zoomOutOf(views: ReturnType<typeof useSavedViews>, out: SwipedOut) {
  if (views.get(out.machineId, out.workspaceId).zoom[out.tab] === out.pane) {
    views.zoom(out.machineId, out.workspaceId, out.tab, null);
  }
}

/**
 * A Workspace as a layout: its Tabs, the selected Tab's canvas, and the Pane screens over it, or
 * its Machine's state while it is not connected. The Workspace opens as this device left it, and
 * every change of Tab or zoom is saved. Kill Workspace, or the Machine leaving, ends it. Another
 * Workspace from the Workspaces sheet takes its place in the same layout, as its route's params.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  // The Workspace route's own params, which a switch from the Workspaces sheet changes. Its
  // routes keep the ones they came in with, which the layout's search params would put first.
  const route = useRoute();
  const { machineId, workspaceId } = route.params as Params;
  const key = `${machineId}/${workspaceId}`;
  const snapshot = useMachines();
  const client = useMachineClient();
  const router = useRouter();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const views = useSavedViews();
  const saved = useSavedView(machineId, workspaceId);
  // The Workspace as shown last, for a Machine that drops and keeps no list.
  const [last, setLast] = useState<{ key: string; workspace: Workspace } | null>(null);
  const kept = last?.key === key ? last.workspace : null;
  const listed = workspaceView(snapshot, machineId, workspaceId, kept);
  // A Workspace its Machine has yet to list shows the Machine's state, with nothing to name.
  const view: Exclude<WorkspaceView, { kind: "awaited" }> =
    listed.kind === "awaited"
      ? { ...listed, kind: "unreachable", workspace: { ...EMPTY, id: workspaceId } }
      : listed;
  const shownWorkspace = view.kind === "gone" ? kept : view.workspace;
  if (listed.kind !== "gone" && listed.kind !== "awaited" && listed.workspace !== kept) {
    setLast({ key, workspace: listed.workspace });
  }
  const workspace = shownWorkspace ?? EMPTY;
  const connected = view.kind === "tabs";

  const rows = workspaceRows(snapshot);
  // Another Workspace from the Workspaces sheet takes this one's place in this layout: the route's
  // params change, and the header, the bar and the sheet stay. A change to the app's stack would
  // wait for the sheet's own transition to end, well after the sheet looks gone. The Workspace
  // comes in as it was left, on its zoomed Pane if it had one, which the Pane screens then follow
  // as they follow a Tab switch, and runs its action. Back still leaves for Home. The content
  // slides in from where the sheet lists the next Workspace, below this one or above, at once as
  // the sheet goes down. A sheet takes one switch, the first asked of it.
  const sheetUp = useRef(false);
  const switched = useRef(false);
  // Whether the sheet is asked for as of the last event.
  const sheetAsked = useRef(false);
  // Whether the sheet was closed from here and asked for again on its way down: the system
  // reports that sheet gone, and then brings it back up. A sheet the person takes down is reported
  // gone while it is still asked for, before its close, and stays gone.
  const sheetBack = useRef(false);
  // Whether the sheet is on its way down: closed from here, and not yet reported gone.
  const [sheetGoing, setSheetGoing] = useState(false);
  // Whether the sheet's own view has been told it is asked for, which it is as the ask renders,
  // and how things stood before an ask it has not been told of yet.
  const sheetTold = useRef(false);
  const beforeAsk = useRef({ up: false, back: false });
  const showSheet = (open: boolean) => {
    if (open && !sheetAsked.current) {
      beforeAsk.current = { up: sheetUp.current, back: sheetBack.current };
    }
    sheetBack.current = open && (sheetBack.current || (sheetUp.current && !sheetAsked.current));
    if (open) sheetUp.current = true;
    sheetAsked.current = open;
    setSheetGoing(!open && sheetUp.current);
    setSheet(open);
  };
  /**
   * Takes back an ask for the sheet that has not rendered, as Android's Back does when it comes
   * in the same moment as the tap on Workspaces. The sheet's view never heard of that ask, and
   * will not say the sheet has gone down, so everything stands as it did before it.
   */
  const unaskSheet = () => {
    sheetUp.current = beforeAsk.current.up;
    sheetBack.current = beforeAsk.current.back;
    sheetAsked.current = false;
    setSheetGoing(sheetUp.current);
    setSheet(false);
  };
  // Whether the sheet was asked for while the person was taking it down: the system says so only
  // once it is gone, so the sheet is still up and asked for until then. It comes up again once
  // the system has said both, two frames on: the sheet's view takes a change back to open only
  // after it has taken the one to closed.
  const sheetAgain = useRef(false);
  const reopenSheet = () => {
    if (!sheetAgain.current || sheetUp.current || sheetAsked.current) return;
    sheetAgain.current = false;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!sheetUp.current) showSheet(true);
      }),
    );
  };
  // What opens once the sheet has gone down: a screen that would open under the sheet, which is a
  // window of its own, and stay there. It opens over the Workspace that asked for it only.
  const afterSheet = useRef<{ key: string; open: () => void } | null>(null);
  const leaveSheetFor = (open: () => void) => {
    if (!sheetUp.current) return open();
    afterSheet.current = { key, open };
    showSheet(false);
  };
  const slide = useContentSlide();
  // What the header said as another Workspace took this one's place, which it says until that
  // Workspace's content starts to slide in. The picture of this one stands still until then, some
  // hundred milliseconds, under a header that would name the next one already.
  const [headerLeft, setHeaderLeft] = useState<HeaderText | null>(null);
  const headerNow = useRef<HeaderText | null>(null);
  useEffect(() => {
    if (headerLeft === null) return;
    const timer = setTimeout(() => setHeaderLeft(null), MOVE_FOR);
    return () => clearTimeout(timer);
  }, [headerLeft]);
  const switchNow = (
    { machineId: nextMachine, workspace: { id: nextId } }: WorkspaceRow,
    action?: WorkspaceAction,
  ): boolean => {
    // What is listed as the content changes, not as it was picked: a Workspace gone meanwhile
    // would take this one's place only to leave for Home.
    const next = workspaceView(client.getSnapshot(), nextMachine, nextId, null).kind;
    if (next === "gone" || next === "awaited") return false;
    // This Workspace's own place on the app's stack, which it may have left by now.
    const stack = navigation.getState();
    if (stack === undefined || !stack.routes.some((each) => each.key === route.key)) return false;
    askAction(`${nextMachine}/${nextId}`, action);
    setPicking(null);
    setLeaving(null);
    const params = { machineId: nextMachine, workspaceId: nextId };
    navigation.setParams(params);
    // Its own routes carry the Workspace's params too, which its path is made from.
    const inner = stack.routes.find((each) => each.key === route.key)?.state;
    for (const each of inner?.routes ?? []) {
      navigation.dispatch({
        type: "SET_PARAMS",
        payload: { params },
        source: each.key,
        target: inner?.key,
      });
    }
    return true;
  };
  // As the Workspaces sheet listed them last: the list every switch but New Worktree's comes from.
  const sheetListed = useRef<readonly WorkspaceRow[] | null>(null);
  const switchTo = (
    next: WorkspaceRow,
    action?: WorkspaceAction,
    listed: readonly WorkspaceRow[] = sheetListed.current ?? listedRows(listEntries(rows)),
  ) => {
    if (sheetUp.current) {
      if (switched.current) return;
      switched.current = true;
      showSheet(false);
    }
    const order = listed.map((each) => each.key);
    slide.move(
      workspaceSlide(order, key, next.key),
      () => {
        // Set first, in the render the next Workspace comes in by.
        setHeaderLeft(headerNow.current);
        const changed = switchNow(next, action);
        if (!changed) setHeaderLeft(null);
        return changed;
      },
      undefined,
      () => setHeaderLeft(null),
    );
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

  const [zoomed, setZoomed] = useState<ShownPane | null | undefined>(undefined);
  // Split Right or Split Down waiting for a Pane, on the canvas of the Tab it started on.
  const [picking, setPicking] = useState<{ tab: string; side: SplitSide } | null>(null);
  const [sheet, setSheet] = useState(false);
  useLayoutEffect(() => {
    sheetTold.current = sheet;
  }, [sheet]);
  // A split from a Tab of one Pane keeps that Pane on the whole page until the new Pane's screen
  // has come in over it, from the side it split to. The canvas of the two never shows on the way:
  // the Machine mostly lists the new Pane before it answers the split. A split that will not bring
  // the new Pane's screen, whose Pane is listed late, or whose screen does not come all the way
  // in, ends it all the same. Only the split that took the hold, by its `request`, ends it so.
  const [held, setHeld] = useState<{
    request: number;
    tab: string;
    pane: string;
    /** Whether the new Pane's screen was asked for. */
    sent?: true;
  } | null>(null);
  const release = (request: number) => setHeld((now) => (now?.request === request ? null : now));
  // The Pane whose screen has come all the way in.
  const [settled, setSettled] = useState<string | null>(null);
  // The Pane whose screen comes in by a move of its own that has yet to start: it grows out of its
  // tile, or slides in from the side it split to. The system can start either some time after it
  // is asked: a zoom while the zoom before it settles, and on Android any push once the screen
  // has drawn, some hundred milliseconds on. The header names the Pane once its screen moves,
  // and until then what the screen comes in `over`: the Pane it split from, or the Workspace.
  const [arriving, setArriving] = useState<{ id: string; over: Pane | null } | null>(null);
  useEffect(() => {
    if (arriving === null) return;
    const timer = setTimeout(() => setArriving(null), MOVE_FOR);
    return () => clearTimeout(timer);
  }, [arriving]);
  // The Pane screen told to zoom out, until it has: the header keeps naming its Pane until the
  // screen is `moving`, and Back is held until it is gone. `by` is what moves it and says so.
  const [leaving, setLeaving] = useState<{
    pane: Pane | null;
    by: "system" | "stage";
    moving: boolean;
  } | null>(null);
  useEffect(() => {
    if (leaving === null) return;
    const timer = setTimeout(() => setLeaving(null), MOVE_FOR);
    return () => clearTimeout(timer);
  }, [leaving]);
  // Whether a swipe has the Pane screen on top, `held` under the finger or let go and `leaving`:
  // until the stack says the screen is gone, or the swipe is let go to stay.
  const [swiping, setSwiping] = useState<"held" | "leaving" | null>(null);
  // The zoom a swipe is taking away, until the stack says its screen is gone. The Workspace may
  // leave first, by the Back that shows meanwhile, and then no canvas comes on top to say so.
  const swipedOut = useRef<SwipedOut>(null);
  useEffect(
    () => () => {
      if (swipedOut.current !== null) zoomOutOf(views, swipedOut.current);
    },
    [views],
  );
  const leaveZoomed = () => {
    if (zoomed == null) return;
    // Set first: the stage may say at once that nothing will move.
    setLeaving({ pane: zoomed.pane, by: zoomed.out, moving: false });
    zoomed.leave(true);
  };
  // A Pane screen told to zoom out that has yet to start out.
  const waitingOut = leaving !== null && !leaving.moving;
  useEffect(() => {
    if (held?.sent !== true) return;
    const timer = setTimeout(() => release(held.request), ARRIVE_FOR);
    return () => clearTimeout(timer);
  }, [held]);
  // The Pane screen on top as of the last event, not the last render, for a split that answers
  // after the person moved on.
  const showingNow = useRef<ShownPane | null | undefined>(undefined);
  // Whether the Workspace route is on top: not under Settings, a New Worktree, or another screen.
  const focused = useIsFocused();
  // What the Workspace shows. The commands below read the same view of the Tabs.
  const shown = shownView(saved, workspace.tabs);
  const tab = shown.tab;
  // A pending split ends once its canvas is gone: its Tab closed, was left, or has one Pane, or the
  // Machine is no longer connected.
  if (picking !== null && (!connected || tab?.id !== picking.tab || tab.panes.length < 2)) {
    setPicking(null);
  }
  const splitView: SplitView | null =
    focused && !sheet && tab !== null ? { tab: tab.id, pane: zoomed?.id ?? null } : null;
  // What is saved as shown at this moment, which a Tab opened or a Pane screen taken up since
  // this render may have changed.
  const shownNow = () => {
    const saved = views.get(machineId, workspaceId);
    return shownView(saved, workspace.tabs);
  };
  // What the Workspace shows at this moment: the Tab saved as selected now, and the Pane screen
  // on top now. `null` under a sheet, until it has gone all the way down, or a screen, or the
  // Machine's state.
  const viewNow = (): SplitView | null => {
    if (sheetUp.current || !navigation.isFocused()) return null;
    if (workspaceView(client.getSnapshot(), machineId, workspaceId, null).kind !== "tabs") {
      return null;
    }
    const selected = shownNow().tab;
    return selected && { tab: selected.id, pane: showingNow.current?.id ?? null };
  };
  /** Whether the Machine's latest list has the Pane `pane` in the Tab `tab`. */
  const listsNow = (tab: string, pane: string) => {
    const latest = workspaceView(client.getSnapshot(), machineId, workspaceId, null);
    return (
      latest.kind === "tabs" &&
      latest.workspace.tabs.some(
        (each) => each.id === tab && each.panes.some((listed) => listed.id === pane),
      )
    );
  };

  const paneHref = (pane: Pane, enter: PaneEnter = "zoom"): Href => ({
    pathname: "/workspace/[machineId]/[workspaceId]/pane/[paneId]",
    params: { machineId, workspaceId, paneId: pane.id, ...(enter !== "zoom" && { enter }) },
  });

  const commands = useTabCommands({
    client,
    machineId,
    workspace,
    onKill: () => row && alerts.handlers.onKillWorkspace?.(row),
    kill: killState(alerts, row, stale),
    connected,
    onOpened: (tab) => selectTab(tab),
    // The new Pane's screen comes in from the side it split to, in place of the Pane screen.
    onSplit: (pane, split) => {
      const shows =
        pane !== null && stillShows(split.from, viewNow()) && listsNow(split.tab, split.source);
      if (!shows) return release(split.request);
      setHeld((now) => (now?.request === split.request ? { ...now, sent: true } : now));
      const href = paneHref(pane, split.side);
      if (zoomed) router.replace(href);
      else router.push(href);
    },
    // A new Pane listed late comes in over the canvas, which shows meanwhile.
    onSplitLate: (split) => release(split.request),
    // A split of a Tab's only Pane, on the canvas, takes the hold, a Try Again of one too.
    onSplitSent: (split) => {
      if (split.from.pane !== null) return;
      setHeld({ request: split.request, tab: split.tab, pane: split.source });
    },
    view: splitView,
  });
  // The split ends there too: the person moved on, or nothing shows it.
  if (
    held !== null &&
    (splitView === null || tab?.id !== held.tab || !tab.panes.some((pane) => pane.id === held.pane))
  ) {
    setHeld(null);
  }
  const only =
    tab === null
      ? null
      : tab.panes.length === 1
        ? tab.panes[0]
        : held?.tab === tab.id
          ? (tab.panes.find((pane) => pane.id === held.pane) ?? null)
          : null;

  // Whether the Pane screen on top closed on its way out, by Zoom Out or under a swipe: it leaves
  // for the canvas it was going to, not for the Pane beside it that the saved view gives way to.
  const onWayOut = zoomed != null && (swiping !== null || leaving?.pane?.id === zoomed.id);
  const closedOnWayOut =
    onWayOut && !workspace.tabs.some((each) => each.panes.some((pane) => pane.id === zoomed.id));

  // What was saved, less what no longer exists, with the Tab shown in place of a gone one. It
  // settles the view saved now, which a Tab just opened may have changed since this render.
  // Under another screen it waits, and settles again once the Workspace is on top.
  useEffect(() => {
    if (!connected || !focused) return;
    if (closedOnWayOut && tab !== null) views.zoom(machineId, workspaceId, tab.id, null);
    views.update(machineId, workspaceId, (current) =>
      settledView(current, shownNow(), workspace.tabs),
    );
  });

  // The Pane screens follow the shown Tab's saved zoom: a change of Tab or of Worktree, or the
  // zoomed Pane closing, goes to that Tab's zoomed Pane or its canvas at once. This is the one
  // place a Pane screen is told to leave. `heading` is where the last step went. Under another
  // screen, as Machine Settings opened from the Machine's state, it waits until the Workspace is on
  // top again, so it never replaces that screen.
  const heading = useRef<string | null | undefined>(undefined);
  const wanted = closedOnWayOut ? null : shown.pane;
  // The Pane the header still names on its way out: only while its Tab still shows and lists it.
  const departing = leaving !== null && !leaving.moving ? leaving.pane : null;
  const leavingPane =
    departing !== null && tab !== null && tab.panes.some((pane) => pane.id === departing.id)
      ? departing
      : null;
  const showing = zoomed === undefined ? undefined : (zoomed?.id ?? null);
  // The Pane screen on top that the Workspace has taken up as what it shows.
  const adopted = useRef<string | null>(null);
  /**
   * Takes up the Pane screen of `id`, on top, as what the Workspace shows: its Tab zoomed into it.
   * A link brings a screen the Workspace did not ask for, so the first time its Pane is listed its
   * Tab is selected too. After that the selected Tab is the person's. A Pane no
   * Tab lists is not taken up: the Workspace takes its screen away.
   */
  const adopt = (id: string) => {
    const owner = workspace.tabs.find((each) => each.panes.some((pane) => pane.id === id));
    if (owner === undefined) return;
    views.zoom(machineId, workspaceId, owner.id, id);
    if (adopted.current === id) return;
    adopted.current = id;
    views.select(machineId, workspaceId, owner.id);
  };
  const follow = useEffectEvent(() => {
    if (showing === undefined || !connected || !navigation.isFocused()) return;
    // What is saved now: a Pane screen taken up in this commit, as a link's once its Machine
    // lists it, is what the Workspace wants, though this render does not know it yet.
    const wanted = closedOnWayOut ? null : shownNow().pane;
    if (showing === (wanted?.id ?? null)) {
      heading.current = undefined;
      return;
    }
    // A screen pushed over the canvas reports once it is on top, though its Pane closed on the
    // way in. The step waits for it, so no second screen goes on top of it.
    const pushed = showing === null ? heading.current : undefined;
    if (
      pushed != null &&
      !workspace.tabs.some((each) => each.panes.some(({ id }) => id === pushed))
    )
      return;
    const step = zoomStep(showing, wanted, heading.current);
    if (step.kind === "stay") return;
    // iOS takes no screen off the stack until a sheet on its way down is gone. A Pane screen React
    // has removed stands there meanwhile as the picture the system took of it, which can be from
    // before it drew what it leaves for. It stays, and shows that, until the sheet is gone.
    if (HELD_UNDER_SHEET && sheetGoing && step.kind !== "push") return;
    heading.current = wanted?.id ?? null;
    // The screen on top shows the Pane already, so the new screen fades in over it and its late
    // first frame does not show.
    if (step.kind === "push") router.push(paneHref(step.pane, "fade"));
    else if (step.kind === "replace") router.replace(paneHref(step.pane, "fade"));
    // No transition says where the canvas came from, so the Pane screen fades out over it.
    else zoomed?.leave(false);
  });
  useEffect(() => follow(), [showing, wanted?.id, connected, focused, sheetGoing]);

  const selectTab = (next: Tab) => {
    setPicking(null);
    commands.leaveView();
    setLeaving(null);
    views.select(machineId, workspaceId, next.id);
  };
  const switchTab = (id: string) => {
    const next = commands.tabs.find((each) => each.id === id);
    if (next === undefined) return;
    // The bar shows a pill selected from its tap, so a tap back on the selected Tab's pill comes
    // while a switch to another waits for its picture. It takes that switch back, and the Tab
    // stays as it is, zoomed into its Pane too.
    if (next.id === tab?.id) {
      setPicking(null);
      slide.keep();
      return;
    }
    // A card growing into its Pane's screen on iOS gives way to the Tab picked.
    dropGrownCover();
    const order = commands.tabs.map((each) => each.id);
    slide.move(
      tabSlide(order, tab?.id ?? null, next.id),
      () => selectTab(next),
      tab ? { from: tab.id, to: next.id } : undefined,
    );
  };

  // New Tab, New Worktree, or Remove Worktree from another Workspace's menu, once the Tabs show.
  const newWorktreeHref: Href = {
    pathname: "/new-worktree/[machineId]/[workspaceId]",
    params: { machineId, workspaceId },
  };
  const removal = useRemoveWorktree({
    client,
    machineId,
    workspaceId,
    worktree: shownWorkspace?.worktree ?? null,
    connected,
    gone: (machine, other) =>
      workspaceView(client.getSnapshot(), machine, other, null).kind === "gone",
  });
  const runAction = useEffectEvent(() => {
    const action = takeAction(key);
    if (action === "new-tab") commands.newTab();
    // From another Workspace's row the sheet is still on its way down as this one comes in.
    else if (action === "new-worktree") leaveSheetFor(() => router.navigate(newWorktreeHref));
    else if (action === "remove-worktree") removal.start?.();
  });
  useEffect(() => {
    if (connected) runAction();
  }, [connected, key]);

  // The Workspace New Worktree opened takes this one's place once it is listed and this one is on
  // top again.
  const switchAsked = useEffectEvent(() => {
    if (!navigation.isFocused()) return;
    const to = takeSwitch(key, (other) => rows.some((each) => each.key === other));
    const next = rows.find((each) => each.key === to);
    if (next !== undefined) switchTo(next, undefined, listedRows(listEntries(rows)));
  });
  const switchesAsked = useSwitchesAsked();
  useEffect(() => switchAsked(), [snapshot, focused, key, switchesAsked]);

  // The app going to the background leaves the view, for a split answered meanwhile.
  const toBackground = useEffectEvent(() => commands.leaveView());
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") toBackground();
    });
    return () => subscription.remove();
  }, []);

  // One size for every Pane, so a card shows as much as it can, a card wider or taller than the
  // window included, and the zoom into its Pane as much as the page does. The cards take the
  // space for names the canvas lays them out with, which on Android depends on the tiles' widths
  // in the canvas's own size; until a canvas lays out the Tab, the space the names take on tiles
  // the window's size. Of canvases that have laid out the Tab, the one mounted last counts.
  const window = useWindowDimensions();
  const [canvasBands, setCanvasBands] = useState<
    ReadonlyMap<string, { tab: string; height: number | null }>
  >(new Map());
  const namesNow = usePaneNameBand(namedTiles(splitOf(tab?.panes ?? []), window)).height;
  const band =
    [...canvasBands.values()].findLast((shown) => shown.tab === tab?.id && shown.height !== null)
      ?.height ?? namesNow;
  const bandShown = useCallback(
    (canvas: string, shown: { tab: string; height: number | null } | null) => {
      setCanvasBands((before) => {
        const was = before.get(canvas);
        if (
          shown === null ? was === undefined : was?.tab === shown.tab && was.height === shown.height
        )
          return before;
        // A canvas keeps the place it took as it mounted, whatever it tells after.
        const next = new Map(before);
        if (shown === null) next.delete(canvas);
        else next.set(canvas, shown);
        return next;
      });
    },
    [],
  );
  const previews = previewSize(previewRoom(window, tab?.panes ?? [], band), useTerminalFontSize());
  const tilesShown = useTilesShown(tab?.id ?? null, window);
  const screens = usePanePreviews(
    client,
    machineId,
    tab?.panes.map((pane) => pane.id) ?? [],
    connected && focused,
    previews,
    workspace.tabs.flatMap((each) => each.panes.map((pane) => pane.id)),
    tab?.panes.map((pane) => `${pane.name}/${pane.revision ?? ""}`).join("\n"),
    tilesShown.read,
  );

  // Kill Workspace, or the Machine leaving, ends the Workspace: Home shows without it. A
  // Workspace under another screen waits to be shown again.
  const gone = view.kind === "gone";
  // Back does nothing while a Pane screen tapped open has yet to start in, while one told to zoom
  // out has yet to start, and while a swipe holds it under the finger. The header shows Back as
  // the screen starts out, or as the finger lifts from a swipe that takes it away, and Back works
  // from then on, as the system's own Back does after a zoom out. A second tap of a double tap on
  // Zoom Out leaves the Workspace by it: a hold that only blocks a tap comes too late on iOS,
  // which hands the blocked tap to JavaScript some 0.3 s on.
  const backHeld = !gone && (arriving !== null || waitingOut || swiping === "held");
  usePreventRemove(backHeld, () => {});
  useFocusEffect(
    useCallback(() => {
      if (gone) navigation.goBack();
    }, [gone, navigation]),
  );

  const zoomOut = () => {
    setPicking(null);
    setHeld(null);
    commands.leaveView();
    leaveZoomed();
  };
  const closeWorkspaces = () => {
    if (sheetAsked.current && !sheetTold.current) return unaskSheet();
    showSheet(false);
    reopenSheet();
  };
  // Android's Back button and gesture, decided in one place for the Workspace on top, from what is
  // asked and shown as of the last event. The Workspaces sheet is a window of its own, which
  // takes Back some frames after the sheet is asked for. Until then Back comes here, at the
  // earliest before the ask has rendered, and takes the sheet away: the Workspace under it stays,
  // and the Pane screen in it. With no sheet asked for, Back zooms out of a Pane screen as Zoom
  // Out does. Where the Machine's state covers that screen, Back leaves the Workspace as the
  // header's Back does, rather than pop the covered screen and its saved zoom. Under a card that
  // grows into a Pane's screen, Back answers as Zoom Out does there. Anything else is left to the
  // stack.
  const back = useEffectEvent((): boolean => {
    if (!navigation.isFocused()) return false;
    if (sheetAsked.current) {
      closeWorkspaces();
      return true;
    }
    // A card still growing has no screen to zoom out of yet: it goes back to its tile, as Zoom
    // Out sends it, and the Workspace stays.
    if (showingNow.current == null) return cancelGrowth();
    if (connected) zoomOut();
    else navigation.goBack();
    return true;
  });
  useEffect(() => {
    // The listener added last is asked first. The navigation container adds its own, which pops
    // a screen, after this effect in the commit a Workspace opened with the app mounts in. Added
    // once that commit's effects have run, this one is asked before it.
    let subscription: { remove: () => void } | null = null;
    let left = false;
    void Promise.resolve().then(() => {
      if (left) return;
      subscription = BackHandler.addEventListener("hardwareBackPress", () => back());
    });
    return () => {
      left = true;
      subscription?.remove();
    };
  }, []);

  // The Machine's state covers a Pane screen too, so the header names the Workspace then.
  const named =
    !connected || swiping !== null
      ? null
      : (leavingPane ?? (wanted !== null && wanted.id === arriving?.id ? arriving.over : wanted));
  const pickingSide = zoomed ? null : (picking?.side ?? null);
  useEffect(() => {
    if (view.kind !== "gone") {
      headerNow.current = headerText({ view, named, picking: pickingSide });
    }
  });
  if (view.kind === "gone" || row === null) return null;

  // As the Workspaces sheet opens, it reads the screens of each other Workspace's shown Tab, so
  // the one picked slides in with them.
  const readSheetAhead = () => {
    const ahead = new Map<string, string[]>();
    for (const other of rows) {
      if (other.key === key || other.connection !== "connected") continue;
      const saved = views.get(other.machineId, other.workspace.id);
      const panes = shownView(saved, other.workspace.tabs).tab?.panes.map((each) => each.id) ?? [];
      ahead.set(other.machineId, [...(ahead.get(other.machineId) ?? []), ...panes]);
    }
    ahead.forEach((panes, machine) => void readAhead(client, machine, panes, previews));
  };

  const canSplit = (source: Pane) =>
    connected && tab !== null && !commands.closing(tab.id) && !commands.closing(source.id);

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
    tilesShown: tilesShown.tell,
    bandShown,
    tab,
    only,
    zoomed: connected ? wanted : null,
    onTop: zoomed?.id ?? null,
    named,
    headerLeft,
    backHeld,
    ahead: connected && showing == null ? wanted : null,
    settled,
    swiping: swiping !== null,
    picking: pickingSide,
    sheet,
    openWorkspaces: () => {
      readSheetAhead();
      setPicking(null);
      // The button shows again around a sheet on its way down, which the person took there.
      if (sheetUp.current && sheetAsked.current) {
        sheetAgain.current = true;
        return;
      }
      // Opened again on its way down, it is a new sheet, which takes a switch of its own, and
      // nothing opens in its place.
      switched.current = false;
      afterSheet.current = null;
      showSheet(true);
    },
    sheetGone: () => {
      setSheetGoing(false);
      // The sheet the system brings back up is still up.
      if (sheetBack.current) {
        sheetBack.current = false;
        return;
      }
      sheetUp.current = false;
      switched.current = false;
      const after = afterSheet.current;
      afterSheet.current = null;
      if (after?.key === key) after.open();
      reopenSheet();
    },
    closeWorkspaces,
    pickSplit: (side) => setPicking(side !== null && tab !== null ? { tab: tab.id, side } : null),
    canSplit,
    split: (source, side) => {
      setPicking(null);
      if (tab !== null && canSplit(source)) commands.newPane(tab, source, side);
    },
    switchTab,
    reselectTab: (id) => {
      if (id !== tab?.id) return;
      // A card still growing goes back to its tile, as Zoom Out sends it.
      if (showingNow.current == null && cancelGrowth()) return;
      zoomOut();
    },
    zoomOut,
    paneHref,
    onShow: (next) => {
      const left = showingNow.current;
      showingNow.current = next;
      setZoomed(next);
      setSettled((now) => (now === next?.id ? now : null));
      if (next !== null) setLeaving(null);
      if (next?.id !== left?.id) {
        // The screen a swipe took away is gone, and the Tab it was in zooms out. Another Tab may
        // show by now, picked on the screen's way out.
        const out = swipedOut.current;
        if (out !== null && out.pane === left?.id) zoomOutOf(views, out);
        setSwiping(null);
        swipedOut.current = null;
      }
      if (next === null) {
        setHeld(null);
        setArriving(null);
        adopted.current = null;
        // The shown Tab zooms out only as its zoomed Pane's screen leaves for the canvas. The
        // canvas coming back on top from another screen, or showing first as the Workspace comes
        // in, under the Pane it then restores, changes nothing.
        if (tab === null || left == null) return;
        if (views.get(machineId, workspaceId).zoom[tab.id] === left.id) {
          views.zoom(machineId, workspaceId, tab.id, null);
        }
        return;
      }
      // A screen that grows out of its tile over the canvas, or slides in from a split's side over
      // what showed, is named once it moves. Any other is named at once, as it comes in with the
      // Workspace or the Tab, or under a picture.
      if (left?.id !== next.id) {
        const moves = left === null ? next.zooms || next.slides : left !== undefined && next.slides;
        setArriving(moves ? { id: next.id, over: left?.pane ?? null } : null);
      }
      adopt(next.id);
    },
    paneMoving: (id) => setArriving((now) => (now?.id === id ? null : now)),
    paneIn: (id) => {
      setHeld(null);
      setArriving((now) => (now?.id === id ? null : now));
      if (showingNow.current?.id === id) setSettled(id);
    },
    paneMoved: () => setLeaving((now) => (now?.by === "stage" ? null : now)),
    canvasBack: () =>
      setLeaving((now) => (now?.by === "system" && !now.moving ? { ...now, moving: true } : now)),
    canvasIn: () => setLeaving((now) => (now?.by === "system" ? null : now)),
    swipe: (phase) => {
      swipedOut.current = null;
      if (phase === "back") return setSwiping(null);
      if (phase === "moving") {
        // A swipe that begins as the Workspace is covered, or with no Pane screen, changes nothing.
        if (connected && focused && zoomed != null) setSwiping("held");
        return;
      }
      // The swipe leaves the view as Zoom Out does, at once: a split answered before the stack
      // says the screen is gone would bring its new Pane's screen in over it.
      commands.leaveView();
      // Only the swipe the Workspace knows of lets go. What the Workspace shows stays as it is
      // until the stack says the screen is gone.
      setSwiping((now) => (now === null ? null : "leaving"));
      const pane = showingNow.current?.id;
      if (tab !== null && pane !== undefined) {
        swipedOut.current = { machineId, workspaceId, tab: tab.id, pane };
      }
    },
    switchTo: (next) => {
      if (next.key !== key) switchTo(next);
    },
    listedAs: (listed) => {
      sheetListed.current = listed;
    },
    worktreeMenu: (other) =>
      worktreeMenu(other, {
        // The form opens once the sheet is down: opened at once, it would be under the sheet.
        onNewWorktree:
          other.key === key
            ? () => leaveSheetFor(() => router.navigate(newWorktreeHref))
            : () => switchTo(other, "new-worktree"),
        onRemoveWorktree:
          other.key === key ? removal.start : () => switchTo(other, "remove-worktree"),
      }),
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

/** How long a split's hold waits for the new Pane's screen to come all the way in. */
const ARRIVE_FOR = 3000;
/**
 * How long a Pane screen's way in or out counts as under way with no word of its next step: its
 * start, or its end. The system starts a zoom within half a second of the one before it.
 */
const MOVE_FOR = 800;
/**
 * Whether the system holds a change to the stack while the Workspaces sheet goes down. iOS presents
 * the sheet over the stack and takes no screen off it until the sheet's own transition has ended.
 * Android's sheet is a window of its own.
 */
const HELD_UNDER_SHEET = process.env.EXPO_OS === "ios";

/** Stands in while the Workspace is gone, until the layout leaves. */
const EMPTY: Workspace = {
  id: "",
  name: "",
  directory: "",
  terminalSessions: 0,
  tabs: [],
  worktree: null,
  group: null,
  missing: null,
};
