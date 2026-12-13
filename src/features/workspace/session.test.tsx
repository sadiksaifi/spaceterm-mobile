import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { useEffect, type ReactNode } from "react";
import { AppState, type AppStateStatus } from "react-native";

import { MachinesProvider } from "@/shared/machines/client";
import type {
  ConnectionState,
  MachineClient,
  MachinesSnapshot,
  NewPaneResult,
  NewTabResult,
  Pane,
  Tab,
  Workspace,
} from "@/shared/machines/model";

import type { EdgeSwipeEvent } from "@/modules/edge-swipe";

import { pruneCommands } from "./command-store";
import { SlideContext, type ContentSlide } from "./content-slide";
import PaneRoute from "./pane-route";
import { SavedViewsProvider } from "./saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "./session";

// The store and its expiry timer are module-wide, so a refusal left by one test keeps Jest open.
afterEach(() => pruneCommands({ starting: false, machines: [] }));

// The stack the Workspace layout declares, and the Pane route on it. `focused` is whether the
// Workspace is on top of the app's stack; the Pane route is on top of the Workspace's.
// `transitionStart` and `transitionEnd` report the Pane screen's push, as the test says.
// `mockBack.held` is whether the Workspace keeps Back from taking its route away.
type MockTransition = (event: { data: { closing: boolean } }) => void;
const mockTransitionStart = new Set<MockTransition>();
const mockTransitionEnd = new Set<MockTransition>();
const mockBack = { held: false };
// The Pane route's `leaving` param, which the route renders with once `setParams` has set it:
// at once, or while a test holds it, when the test says by `show`.
const mockLeaving = {
  value: undefined as string | undefined,
  told: new Set<() => void>(),
  held: false,
  show: (value: string | undefined) => {
    mockLeaving.value = value;
    mockLeaving.told.forEach((tell) => tell());
  },
};
// The UI thread, which runs what is queued for it at once, or while a test keeps it busy, when the
// test says by `free`.
const mockUi = {
  busy: false,
  queued: [] as (() => void)[],
  free: () => {
    mockUi.busy = false;
    mockUi.queued.splice(0).forEach((run) => run());
  },
};
const mockNavigation = {
  focused: true,
  isFocused: () => mockNavigation.focused,
  setOptions: jest.fn(),
  setParams: jest.fn((params: { leaving?: string }) => {
    if (!mockLeaving.held) mockLeaving.show(params.leaving);
  }),
  dispatch: jest.fn(),
  goBack: jest.fn(),
  getState: () => ({ key: "workspace-stack" }),
  addListener: (name: "transitionStart" | "transitionEnd", listener: MockTransition) => {
    const listeners = {
      transitionStart: mockTransitionStart,
      transitionEnd: mockTransitionEnd,
    }[name];
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn() };
// The Pane route as a tile's link opens it: expo-router marks it with the zoom's source and the
// route's own key.
const mockParams: Record<string, string> = {
  machineId: "",
  workspaceId: "w",
  paneId: "",
  __internal_expo_router_zoom_transition_source_id: "tile",
  __internal_expo_router_zoom_transition_screen_id: "pane-route",
};
let mockStored: string | null = null;
// What the saved views last wrote to the device's storage.
let mockSaved: string | null = null;

// The line of a Pane's name as the system sets it at the default text size.
jest.mock("@/modules/text-metrics", () => {
  // Every name's line at the default text size.
  const lines = (count: number) => ({
    revision: 0,
    standard: 18,
    lines: Array.from({ length: count }, () => ({ height: 18 })),
  });
  return {
    measureSwiftUI: (_style: string, _weight: string, texts: readonly string[]) =>
      lines(texts.length),
    measureCompose: (_typography: string, titles: readonly unknown[]) => lines(titles.length),
    textSizeRevision: () => 0,
    addTextSizeListener: () => ({ remove: () => {} }),
  };
});
jest.mock("expo-router", () => {
  const { useEffect, useSyncExternalStore } = jest.requireActual<typeof import("react")>("react");
  const subscribe = (tell: () => void) => {
    mockLeaving.told.add(tell);
    return () => void mockLeaving.told.delete(tell);
  };
  return {
    useLocalSearchParams: () => ({
      ...mockParams,
      leaving: useSyncExternalStore(subscribe, () => mockLeaving.value),
    }),
    useRouter: () => mockRouter,
    useNavigation: () => mockNavigation,
    useRoute: () => ({ key: "pane-route", params: mockParams }),
    useIsFocused: () => mockNavigation.focused,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    usePreventRemove: (held: boolean) => useEffect(() => void (mockBack.held = held), [held]),
    usePreventZoomTransitionDismissal: () => {},
  };
});
// The view that takes the swipe from the left edge, as the Pane route last rendered it. The test
// says what the view reports of a swipe.
const mockEdge = {
  edge: undefined as number | undefined,
  swipe: (_event: EdgeSwipeEvent) => {},
};
jest.mock("@/modules/edge-swipe", () => ({
  EdgeSwipe: function MockEdgeSwipe({
    edge,
    onSwipe,
    children,
  }: {
    edge?: number;
    onSwipe: (event: { nativeEvent: EdgeSwipeEvent }) => void;
    children: ReactNode;
  }) {
    mockEdge.edge = edge;
    mockEdge.swipe = (nativeEvent) => onSwipe({ nativeEvent });
    return children;
  },
}));
jest.mock("react-native-worklets", () => ({
  scheduleOnRN: (run: () => void) => run(),
  scheduleOnUI: (run: () => void) => (mockUi.busy ? void mockUi.queued.push(run) : run()),
}));
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: {
    getItemSync: () => mockStored,
    setItem: async (_key: string, value: string) => void (mockSaved = value),
  },
}));
// The Pane screen and the canvas draw natively; the route's part is reporting itself and leaving.
// The swipe view around a Pane screen fills behind it with the terminal's background.
jest.mock("./terminal", () => ({
  useTerminalColors: () => ({ background: "#fff" }),
  useTerminalFontSize: () => 13,
}));
jest.mock("./pane-screen", () => ({ __esModule: true, default: () => null }));
jest.mock("./screen", () => ({ __esModule: true, default: () => null }));

function pane(id: string): Pane {
  return { id, name: id, source: null, side: "right", running: false };
}

function tab(id: string, ...panes: string[]): Tab {
  return { id, name: id, panes: panes.map(pane) };
}

function workspace(tabs: Tab[]): Workspace {
  return {
    id: "w",
    name: "api",
    directory: "~/api",
    terminalSessions: tabs.length,
    tabs,
    worktree: null,
    group: null,
    missing: null,
  };
}

/** An answer the test gives when it chooses. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** A Machine whose list changes only when the test publishes one, in a single snapshot. */
function fakeClient(machineId: string, tabs: Tab[], cold = false) {
  let snapshot: MachinesSnapshot = { starting: false, machines: [] };
  const listeners = new Set<() => void>();
  /** The Machine in `connection` with the list `workspaces`, or with none yet. */
  const list = (connection: ConnectionState, workspaces: Workspace[] | null) => {
    const machine = { id: machineId, name: "MacBook Pro", connection, workspaces };
    snapshot = { starting: false, machines: [machine as MachinesSnapshot["machines"][number]] };
    listeners.forEach((listener) => listener());
  };
  const publish = (next: Tab[], connection: ConnectionState = "connected") =>
    list(connection, [workspace(next)]);
  if (cold) list("reconnecting", null);
  else publish(tabs);
  const newTab = deferred<NewTabResult>();
  // The answer to each split, in order.
  const newPanes = [deferred<NewPaneResult>(), deferred<NewPaneResult>()];
  const [newPane] = newPanes;
  let splits = 0;
  const client = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    newTab: jest.fn(() => newTab.promise),
    newPane: jest.fn(() => newPanes[splits++].promise),
    closeTab: jest.fn(async () => ({ kind: "done" })),
    closePane: jest.fn(async () => ({ kind: "done" })),
    connect: jest.fn(async () => {}),
    panePreviews: jest.fn(async () => ({})),
  } as unknown as MachineClient;
  return { client, publish, list, newTab, newPane, newPanes };
}

let machines = 0;
/** The session as the Workspace rendered it last. */
let session: WorkspaceSession;
/**
 * A stage that takes a zoom out's picture and moves it when the test says, by `moves`. `null` for
 * no stage: a zoom out then only takes the Pane screen away.
 */
let staged: {
  moves: (() => void) | null;
  waits?: (() => void)[];
} | null = null;
/** What each move was asked between, in order. */
const stagedBetween: Parameters<ContentSlide["move"]>[2][] = [];
const stagedSlide: ContentSlide = {
  // With `waits`, each move waits for its picture until the test takes it; `keep` drops them.
  move: (_direction, apply, between) => {
    stagedBetween.push(between);
    if (staged?.waits === undefined) apply();
    else staged.waits.push(() => void apply());
  },
  keep: () => {
    if (staged?.waits !== undefined) staged.waits.length = 0;
  },
  zoomOut: (_pane, _fit, apply, moved) => {
    apply(true);
    staged!.moves = moved ?? null;
  },
};

/** What the Workspace named in the header, at each commit. */
let namedAt: (string | null)[] = [];

function Probe() {
  const current = useWorkspace();
  useEffect(() => {
    session = current;
    namedAt.push(current.named?.id ?? null);
  });
  return null;
}

/**
 * The Workspace with `tabs`, opened on the saved `view`, with the Pane screen of `onTop` on top:
 * by default the saved view's zoomed Pane.
 * Each test gets its own Machine, so the grid state the app keeps does not carry over.
 */
async function open(
  tabs: Tab[],
  view: { tab: string; zoom: Record<string, string> },
  onTop = view.zoom[view.tab] ?? "",
  /** Whether the Machine has yet to connect and list anything, as when a link opens the app. */
  cold = false,
) {
  const machineId = `mac-${(machines += 1)}`;
  Object.assign(mockParams, { machineId, paneId: onTop });
  mockStored = JSON.stringify({ [machineId]: { w: view } });
  const fake = fakeClient(machineId, tabs, cold);
  const workspace = (): ReactNode => (
    <MachinesProvider client={fake.client}>
      <SavedViewsProvider>
        <WorkspaceProvider>
          <Probe />
          {mockParams.paneId !== "" && <PaneRoute />}
        </WorkspaceProvider>
      </SavedViewsProvider>
    </MachinesProvider>
  );
  const tree = (): ReactNode =>
    staged === null ? (
      workspace()
    ) : (
      <SlideContext
        value={{
          slide: stagedSlide,
          stage: null,
          tiles: null,
          canvasShown: () => {},
          tileDrawn: () => {},
        }}
      >
        {workspace()}
      </SlideContext>
    );
  const screen = await render(<>{tree()}</>);
  const rerender = () => act(async () => screen.rerender(<>{tree()}</>));
  return { ...fake, machineId, rerender, unmount: () => act(async () => screen.unmount()) };
}

/** Lets the Machine's answers, and a Pane screen's leaving on the next frame, arrive. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

const toPane = (paneId: string) =>
  expect.objectContaining({ params: expect.objectContaining({ paneId }) });

beforeEach(() => {
  mockNavigation.focused = true;
  mockTransitionStart.clear();
  mockTransitionEnd.clear();
  mockBack.held = false;
  mockLeaving.value = undefined;
  mockLeaving.held = false;
  mockUi.busy = false;
  mockUi.queued.length = 0;
  delete mockParams.enter;
  staged = null;
  jest.clearAllMocks();
});

afterEach(() => {
  mockStored = null;
  mockSaved = null;
});

// A Pane screen told to leave asks for its pop on the next frame. A test that ends before that
// frame has the pop arrive in the test after it, so each test waits for the frames it asked for.
const nextFrame = globalThis.requestAnimationFrame;
let frames = 0;
globalThis.requestAnimationFrame = (run) => {
  frames += 1;
  return nextFrame((time) => {
    frames -= 1;
    run(time);
  });
};
afterEach(async () => {
  // Not for ever: a frame asked for under fake timers never comes.
  for (let waited = 0; frames > 0 && waited < 100; waited += 5) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  frames = 0;
});

describe("a split from a Pane screen", () => {
  const tabs = [tab("t1", "a1", "a2")];
  const view = { tab: "t1", zoom: { t1: "a1" } };

  it("follows the new Pane in place of the Pane screen it came from", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));

    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith(toPane("a3"));
  });

  it.each(["right", "down"] as const)(
    "brings the new Pane in by Split %s's side, with nothing of a zoom",
    async (side) => {
      const machine = await open(tabs, view);
      await act(async () => session.split(pane("a1"), side));
      await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
      await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));

      const [href] = mockRouter.replace.mock.calls[0] as [{ params: object }];
      expect(href.params).toEqual({
        machineId: mockParams.machineId,
        workspaceId: "w",
        paneId: "a3",
        enter: side,
      });
    },
  );

  it("stays when the Machine lists a Tab opened since in the same snapshot", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => session.commands.newTab());
    await act(async () => {
      machine.newPane.resolve({ kind: "done", pane: "a3" });
      machine.newTab.resolve({ kind: "done", tab: "t2" });
    });
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2"), tab("t2", "b1")]));
    await settle();

    expect(session.tab?.id).toBe("t2");
    expect(mockRouter.replace).not.toHaveBeenCalledWith(toPane("a3"));
    expect(mockRouter.push).not.toHaveBeenCalledWith(toPane("a3"));
  });

  it("stays under the Workspaces sheet", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => session.openWorkspaces());
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("stays while the Workspaces sheet is still going down", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => session.openWorkspaces());
    await act(async () => session.closeWorkspaces());
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  // The system reports the first sheet gone after the second was asked for, and brings it back up.
  it("stays under a Workspaces sheet opened again on its way down", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => session.openWorkspaces());
    await act(async () => session.closeWorkspaces());
    await act(async () => session.openWorkspaces());
    await act(async () => session.sheetGone());
    // The sheet goes down again, and the split answers before it is gone.
    await act(async () => session.closeWorkspaces());
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  // The system reports a sheet the person took down gone, and only then its close.
  it("follows the new Pane once the person has taken the Workspaces sheet down", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.openWorkspaces());
    await act(async () => session.sheetGone());
    await act(async () => session.closeWorkspaces());
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));

    expect(mockRouter.replace).toHaveBeenCalledWith(toPane("a3"));
  });

  it("stays under the Machine's state", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")], "reconnecting"));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("stays once the Machine left and came back with the Workspace as it was", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish(tabs, "reconnecting"));
    // The first list once connected has the new Pane.
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("stays once the app has been in the background", async () => {
    // React Native's Jest setup mocks AppState, so its listeners are the mock's calls.
    const toApp = (state: AppStateStatus) =>
      jest.mocked(AppState.addEventListener).mock.calls.forEach(([, change]) => change(state));
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => toApp("background"));
    await act(async () => toApp("active"));
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("stays on the canvas after Zoom Out, though the Pane screen has not gone yet", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => session.zoomOut());
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalledWith(toPane("a3"));
    expect(mockRouter.push).not.toHaveBeenCalledWith(toPane("a3"));
  });

  it("stays when the list that has the new Pane no longer has the Pane it split", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a3", "a2")]));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalledWith(toPane("a3"));
    expect(mockRouter.push).not.toHaveBeenCalledWith(toPane("a3"));
  });
});

describe("a split from a Tab of one Pane", () => {
  it("shows the Pane it came from on the whole page until the new Pane's screen is in", async () => {
    const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
    await act(async () => session.split(pane("a1"), "down"));
    // The Machine lists the new Pane before it answers the split.
    await act(async () => machine.publish([tab("t1", "a1", "a3")]));
    expect(session.only?.id).toBe("a1");
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await settle();
    expect(mockRouter.push).toHaveBeenCalledWith(toPane("a3"));
    expect(session.only?.id).toBe("a1");

    mockParams.paneId = "a3";
    await machine.rerender();
    await act(async () => mockTransitionEnd.forEach((end) => end({ data: { closing: false } })));
    expect(session.only).toBeNull();
  });

  describe("whose new Pane's screen does not come", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });
    const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

    it("shows the canvas once the new Pane goes unlisted, and another Pane comes", async () => {
      const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
      await act(async () => session.split(pane("a1"), "right"));
      // The Machine closed the new Pane before this device saw it listed.
      await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
      await act(async () => machine.publish([tab("t1", "a1", "a4")]));
      await wait(2000);

      expect(mockRouter.push).not.toHaveBeenCalled();
      expect(session.only).toBeNull();
    });

    it("follows from a Tab of one Pane a new Pane the Machine lists late", async () => {
      const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
      await act(async () => session.split(pane("a1"), "down"));
      await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
      await wait(2100);
      await act(async () => machine.publish([tab("t1", "a1", "a3")]));

      expect(mockRouter.push).toHaveBeenCalledTimes(1);
      expect(mockRouter.push).toHaveBeenCalledWith(toPane("a3"));
    });

    it("follows from a Pane screen a new Pane the Machine lists late", async () => {
      const machine = await open([tab("t1", "a1", "a2")], { tab: "t1", zoom: { t1: "a1" } });
      await act(async () => session.split(pane("a1"), "right"));
      await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
      await wait(2100);
      await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));

      expect(mockRouter.replace).toHaveBeenCalledTimes(1);
      expect(mockRouter.replace).toHaveBeenCalledWith(toPane("a3"));
    });

    it("keeps the Pane it came from for a second split while the first's Pane goes unlisted", async () => {
      const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
      await act(async () => session.split(pane("a1"), "right"));
      await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
      await act(async () => session.split(pane("a1"), "down"));
      await wait(2000);
      // The first split's Pane closed elsewhere; the second's is listed before its answer.
      await act(async () => machine.publish([tab("t1", "a1", "a4")]));
      expect(session.only?.id).toBe("a1");

      await act(async () => machine.newPanes[1].resolve({ kind: "done", pane: "a4" }));
      expect(mockRouter.push).toHaveBeenCalledTimes(1);
      expect(mockRouter.push).toHaveBeenCalledWith(toPane("a4"));
    });

    it("shows the canvas once the new Pane's screen has not come in for a while", async () => {
      const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
      await act(async () => session.split(pane("a1"), "right"));
      await act(async () => machine.publish([tab("t1", "a1", "a3")]));
      await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
      expect(mockRouter.push).toHaveBeenCalledWith(toPane("a3"));
      await wait(2900);
      expect(session.only?.id).toBe("a1");

      await wait(100);
      expect(session.only).toBeNull();
    });
  });

  it("shows the Pane it came from on the whole page again for a Try Again of the split", async () => {
    const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
    await act(async () => session.split(pane("a1"), "down"));
    await act(async () => machine.newPane.resolve({ kind: "failed" }));
    await act(async () => session.commands.retry(session.commands.failure!));
    // The Machine lists the new Pane before it answers the second send.
    await act(async () => machine.publish([tab("t1", "a1", "a3")]));
    expect(session.only?.id).toBe("a1");

    await act(async () => machine.newPanes[1].resolve({ kind: "done", pane: "a3" }));
    await settle();
    expect(mockRouter.push).toHaveBeenCalledWith(toPane("a3"));
    expect(session.only?.id).toBe("a1");
  });

  it("lets go of the Pane it came from for a Tab switch away and back before the answer", async () => {
    const machine = await open([tab("t1", "a1"), tab("t2", "b1")], { tab: "t1", zoom: {} });
    await act(async () => session.split(pane("a1"), "down"));
    await act(async () => session.switchTab("t2"));
    await act(async () => session.switchTab("t1"));
    await act(async () => machine.newPane.resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3"), tab("t2", "b1")]));
    await settle();

    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(session.only).toBeNull();
  });

  it("shows the canvas for a second Pane listed after the split was refused", async () => {
    const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
    await act(async () => session.split(pane("a1"), "right"));
    await act(async () => machine.newPane.resolve({ kind: "failed" }));
    await act(async () => machine.publish([tab("t1", "a1", "a3")]));
    expect(session.only).toBeNull();
  });
});

describe("the shown Tab closing", () => {
  it.each([
    ["after it", "t2", "t3"],
    ["before it, when it was the last", "t3", "t2"],
  ])("shows the Tab %s", async (_where, closed, next) => {
    const tabs = [tab("t1", "a1"), tab("t2", "b1"), tab("t3", "c1")];
    const machine = await open(tabs, { tab: closed, zoom: {} });
    await act(async () => machine.publish(tabs.filter((each) => each.id !== closed)));
    await settle();

    expect(session.tab?.id).toBe(next);
  });
});

describe("the zoomed Pane closing", () => {
  it("leaves its Pane screen once for the Tab's last Pane on its own", async () => {
    const machine = await open([tab("t", "p1", "p2")], { tab: "t", zoom: { t: "p2" } });
    await act(async () => machine.publish([tab("t", "p1")]));
    await settle();

    expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
    expect(mockNavigation.dispatch).toHaveBeenCalledWith({
      type: "POP",
      payload: { count: 1 },
      source: "pane-route",
      target: "workspace-stack",
    });
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    expect(session.tab?.id).toBe("t");
  });

  it.each([
    ["after it", "p2", "p3"],
    ["before it, when it was the last", "p3", "p2"],
  ])("zooms into the Pane %s", async (_where, closed, next) => {
    const panes = ["p1", "p2", "p3"];
    const machine = await open([tab("t", ...panes)], { tab: "t", zoom: { t: closed } });
    await act(async () => machine.publish([tab("t", ...panes.filter((each) => each !== closed))]));
    await settle();

    expect(session.zoomed?.id).toBe(next);
  });

  it("zooms into the Pane after it once back from another screen, reconnected meanwhile", async () => {
    const machine = await open([tab("t", "p1", "p2", "p3")], { tab: "t", zoom: { t: "p2" } });
    await act(async () => machine.publish([tab("t", "p1", "p2", "p3")], "reconnecting"));
    mockNavigation.focused = false;
    await machine.rerender();

    await act(async () => machine.publish([tab("t", "p1", "p3")]));
    mockNavigation.focused = true;
    await machine.rerender();
    await settle();
    expect(session.zoomed?.id).toBe("p3");
  });

  it("goes to the canvas when it closes on its way out by Zoom Out, never naming the next", async () => {
    const machine = await open([tab("t", "p1", "p2", "p3")], { tab: "t", zoom: { t: "p2" } });
    await act(async () => session.zoomOut());
    namedAt = [];

    await act(async () => machine.publish([tab("t", "p1", "p3")]));
    await settle();
    expect(session.zoomed).toBeNull();
    expect(namedAt).not.toContain("p3");
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["held", ["moving"]],
    ["let go", ["moving", "gone"]],
  ] as const)("goes to the canvas when it closes under a swipe %s", async (_how, phases) => {
    const machine = await open([tab("t", "p1", "p2", "p3")], { tab: "t", zoom: { t: "p2" } });
    for (const phase of phases) await act(async () => session.swipe(phase));

    await act(async () => machine.publish([tab("t", "p1", "p3")]));
    await settle();
    expect(session.zoomed).toBeNull();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("zooms into the next Pane after a Zoom Out that never moved", async () => {
    jest.useFakeTimers();
    try {
      const machine = await open([tab("t", "p1", "p2", "p3")], { tab: "t", zoom: { t: "p2" } });
      const leave = jest.fn();
      await act(async () =>
        session.onShow({ id: "p2", pane: null, zooms: false, slides: false, out: "stage", leave }),
      );
      await act(async () => session.zoomOut());
      expect(leave).toHaveBeenCalledWith(true);
      // The screen never leaves, and the Workspace stops waiting for it.
      await act(async () => jest.advanceTimersByTime(1000));

      await act(async () => machine.publish([tab("t", "p1", "p3")]));
      await act(async () => jest.advanceTimersByTime(100));
      expect(session.zoomed?.id).toBe("p3");
    } finally {
      jest.useRealTimers();
    }
  });

  it("waits for a screen on its way in whose Pane closed, then puts the next in its place", async () => {
    const tabs = [tab("t1", "a1", "a2"), tab("t2", "q1", "q2", "q3")];
    const machine = await open(tabs, { tab: "t1", zoom: { t2: "q2" } }, "");
    await act(async () => session.onShow(null));
    await act(async () => session.switchTab("t2"));
    expect(mockRouter.push).toHaveBeenCalledWith(toPane("q2"));

    await act(async () => machine.publish([tabs[0], tab("t2", "q1", "q3")]));
    await settle();
    expect(mockRouter.push).toHaveBeenCalledTimes(1);

    await act(async () =>
      session.onShow({
        id: "q2",
        pane: null,
        zooms: false,
        slides: false,
        out: "system",
        leave: () => {},
      }),
    );
    expect(mockRouter.replace).toHaveBeenCalledWith(toPane("q3"));
  });

  it("takes away a Pane screen whose Pane closed before it came on top", async () => {
    await open([tab("t", "p1", "p2")], { tab: "t", zoom: {} }, "p3");
    await settle();

    expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
    expect(mockNavigation.dispatch).toHaveBeenCalledWith({
      type: "POP",
      payload: { count: 1 },
      source: "pane-route",
      target: "workspace-stack",
    });
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
  });
});

describe("a pending split", () => {
  const tabs = [tab("t1", "a1", "a2"), tab("t2", "b1", "b2")];
  const view = { tab: "t1", zoom: {} };

  it("ends when its Tab closes, rather than split the Tab shown next", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.pickSplit("down"));
    expect(session.picking).toBe("down");

    await act(async () => machine.publish([tab("t2", "b1", "b2")]));
    expect(session.tab?.id).toBe("t2");
    expect(session.picking).toBeNull();
  });

  it("ends when its Tab is left with one Pane, and does not come back with a second", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.pickSplit("right"));

    await act(async () => machine.publish([tab("t1", "a1"), tab("t2", "b1", "b2")]));
    expect(session.picking).toBeNull();
    await act(async () => machine.publish(tabs));
    expect(session.picking).toBeNull();
  });

  it("ends when another Tab is selected", async () => {
    await open(tabs, view);
    await act(async () => session.pickSplit("right"));
    await act(async () => session.switchTab(session.commands.tabs[1].id));

    expect(session.picking).toBeNull();
  });
});

describe("a pending split under the Machine's state", () => {
  it("ends when the Machine leaves, and stays ended once it is back", async () => {
    const tabs = [tab("t1", "a1", "a2")];
    const machine = await open(tabs, { tab: "t1", zoom: {} });
    await act(async () => session.pickSplit("down"));

    await act(async () => machine.publish(tabs, "reconnecting"));
    expect(session.picking).toBeNull();
    await act(async () => machine.publish(tabs));
    expect(session.picking).toBeNull();
  });
});

describe("reconnecting under another screen", () => {
  it("waits for the Workspace to be on top before it zooms into the selected Tab", async () => {
    const tabs = [tab("t1", "a1", "a2"), tab("t2", "b1", "b2")];
    const machine = await open(tabs, { tab: "t1", zoom: { t1: "a1", t2: "b1" } });

    await act(async () => machine.publish(tabs, "not-connected"));
    await act(async () => session.switchTab(session.commands.tabs[1].id));
    // Machine Settings opens from the Machine's state, over the Workspace.
    await act(async () => session.onMachineSettings());
    mockNavigation.focused = false;
    await machine.rerender();
    await act(async () => machine.publish(tabs));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();

    mockNavigation.focused = true;
    await machine.rerender();
    await settle();

    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith(toPane("b1"));
  });
});

describe("Zoom Out the system starts late", () => {
  const tabs = [tab("t1", "a1", "a2")];
  const view = { tab: "t1", zoom: { t1: "a1" } };

  it("names the Pane until the canvas starts back on top", async () => {
    await open(tabs, view);
    await act(async () => session.zoomOut());
    // The canvas is the route on top at once; the Pane screen has yet to move.
    await act(async () => session.onShow(null));
    expect(session.named?.id).toBe("a1");

    await act(async () => session.canvasBack());
    expect(session.named).toBeNull();
  });

  it("names the Workspace at once for a Tab switch meanwhile", async () => {
    await open([...tabs, tab("t2", "b1")], view);
    await act(async () => session.zoomOut());
    await act(async () => session.onShow(null));
    await act(async () => session.switchTab("t2"));

    expect(session.named).toBeNull();
  });

  it("names the Workspace after a while when the canvas does not report", async () => {
    jest.useFakeTimers();
    try {
      await open(tabs, view);
      await act(async () => session.zoomOut());
      await act(async () => session.onShow(null));
      await act(async () => jest.advanceTimersByTime(700));
      expect(session.named?.id).toBe("a1");

      await act(async () => jest.advanceTimersByTime(100));
      expect(session.named).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("Zoom Out by the stage's picture", () => {
  const tabs = [tab("t1", "a1", "a2")];
  const view = { tab: "t1", zoom: { t1: "a1" } };

  it("names the Pane until the picture starts to leave, whatever the hidden pop reports", async () => {
    // A Pane screen a split brought in has no tile to zoom back into, so the stage moves it.
    mockParams.enter = "right";
    staged = { moves: null };
    await open(tabs, view);
    await act(async () => session.zoomOut());
    await act(async () => session.onShow(null));
    // The Pane screen goes at once under the picture, and the canvas reports that pop.
    await act(async () => session.canvasBack());
    await act(async () => session.canvasIn());
    expect(session.named?.id).toBe("a1");

    await act(async () => staged!.moves!());
    expect(session.named).toBeNull();
  });
});

// The view around a Pane screen takes the swipe and moves the screen itself. The Workspace learns
// of it as the view holds the screen, and as the finger lifts.
describe("a swipe from the left edge on a Pane screen", () => {
  const tabs = [tab("t1", "a1", "a2")];
  const view = { tab: "t1", zoom: { t1: "a1" } };
  const holds = () => act(async () => mockEdge.swipe({ phase: "start" }));
  const lifts = (out: boolean, held = true) =>
    act(async () => mockEdge.swipe({ phase: "end", held, out }));
  const pops = expect.objectContaining({ type: "POP" });

  it("is taken within the edge, while the screen shows its Pane on top", async () => {
    const machine = await open(tabs, view);
    expect(mockEdge.edge).toBe(36);

    mockNavigation.focused = false;
    await machine.rerender();
    expect(mockEdge.edge).toBeUndefined();
  });

  it("is taken on a screen a split brought in too", async () => {
    mockParams.enter = "right";
    await open(tabs, view);
    expect(mockEdge.edge).toBe(36);
  });

  it("is not taken under the Machine's state", async () => {
    const machine = await open(tabs, view);
    await act(async () => machine.publish(tabs, "not-connected"));
    expect(mockEdge.edge).toBeUndefined();
  });

  it("names the Workspace and holds Back while it holds the screen", async () => {
    await open(tabs, view);
    expect(session.named?.id).toBe("a1");
    await holds();

    expect(session.named).toBeNull();
    expect(session.swiping).toBe(true);
    expect(mockBack.held).toBe(true);
    // The Workspace took no screen away: the swipe may still be let go short.
    expect(mockNavigation.dispatch).not.toHaveBeenCalled();
    expect(session.zoomed?.id).toBe("a1");
  });

  // The Pane screen reports itself whenever the Machine lists its Pane anew.
  it("keeps the Workspace named as the Machine lists the Pane again meanwhile", async () => {
    const machine = await open(tabs, view);
    await holds();
    await act(async () => machine.publish([tab("t1", "a1", "a2")]));

    expect(session.named).toBeNull();
    expect(mockBack.held).toBe(true);
  });

  // Zoom Out is there for a tap as the screen is on its way back.
  it("names the Pane again as it is let go short", async () => {
    await open(tabs, view);
    await holds();
    await lifts(false);

    expect(session.named?.id).toBe("a1");
    expect(session.swiping).toBe(false);
    expect(session.zoomed?.id).toBe("a1");
    expect(mockBack.held).toBe(false);
    expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  });

  // The view ends the screen's pop as the finger lifts, and the stack takes the route away a
  // moment later.
  it("lets Back work as the finger lifts from one that takes the screen away", async () => {
    await open(tabs, view);
    await holds();
    await lifts(true);

    expect(session.named).toBeNull();
    expect(session.swiping).toBe(true);
    expect(mockBack.held).toBe(false);
    // The screen is on top until the stack says otherwise, and the Workspace takes none away.
    expect(session.zoomed?.id).toBe("a1");
    expect(mockNavigation.dispatch).not.toHaveBeenCalled();

    await act(async () => session.onShow(null));
    expect(session.zoomed).toBeNull();
    expect(session.named).toBeNull();
    expect(mockBack.held).toBe(false);
  });

  it("keeps the Workspace named as the Machine lists the Pane again on its screen's way out", async () => {
    const machine = await open(tabs, view);
    await holds();
    await lifts(true);
    await act(async () => machine.publish([tab("t1", "a1", "a2")]));

    expect(session.named).toBeNull();
    expect(mockBack.held).toBe(false);
  });

  // Back shows before the stack has said the screen is gone, and no canvas comes on top of a
  // Workspace that has left.
  it("leaves the Tab zoomed out when Back leaves the Workspace on the screen's way out", async () => {
    const machine = await open(tabs, view);
    await holds();
    await lifts(true);
    await machine.unmount();
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)));

    expect(JSON.parse(mockSaved!)[machine.machineId].w.zoom).toEqual({});
  });

  it("leaves the Tab zoomed in when the Workspace leaves with its Pane screen held or in place", async () => {
    const machine = await open(tabs, view);
    await holds();
    await machine.unmount();
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)));

    // Nothing written leaves the view as it was read.
    const saved = mockSaved === null ? view : JSON.parse(mockSaved)[machine.machineId].w;
    expect(saved.zoom).toEqual({ t1: "a1" });
  });

  // The Machine may answer before the stack says the screen is gone, with the screen on top still.
  it("ends a split that waits for its Pane as it is let go, as Zoom Out does", async () => {
    const machine = await open(tabs, view);
    await act(async () => session.split(session.tab!.panes[0], "right"));
    await holds();
    await lifts(true);
    await act(async () => machine.newPanes[0].resolve({ kind: "done", pane: "a3" }));
    await act(async () => machine.publish([tab("t1", "a1", "a2", "a3")]));
    await settle();
    await act(async () => session.onShow(null));
    await settle();

    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("leaves the Tab zoomed out when another Tab is picked on the screen's way out", async () => {
    await open([tab("t1", "a1", "a2"), tab("t2", "b1", "b2")], view);
    await holds();
    await lifts(true);
    await act(async () => session.switchTab("t2"));
    await settle();
    await act(async () => session.onShow(null));
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)));

    expect(session.tab?.id).toBe("t2");
    expect(JSON.parse(mockSaved!)[session.machineId].w.zoom).toEqual({});
  });

  it("is none when the Workspace takes the screen away", async () => {
    await open(tabs, view);
    await act(async () => session.zoomOut());
    await holds();
    // Zoom Out's own rule holds: the Pane is named until the canvas starts back on top.
    expect(session.named?.id).toBe("a1");
  });

  it("is none when another screen covers the Workspace", async () => {
    await open(tabs, view);
    mockNavigation.focused = false;
    await holds();
    expect(session.named?.id).toBe("a1");
  });

  // The view holds no screen whose stack is still moving, as while its zoom in settles.
  it("zooms out as Zoom Out does when it could hold nothing and is let go far enough", async () => {
    await open(tabs, view);
    await lifts(true, false);
    expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(pops);
  });

  it("does nothing when it could hold nothing and is let go short", async () => {
    await open(tabs, view);
    await lifts(false, false);
    expect(mockNavigation.dispatch).not.toHaveBeenCalled();
    expect(session.named?.id).toBe("a1");
  });

  it("does nothing to a screen another one covers by the time it is let go", async () => {
    await open(tabs, view);
    mockNavigation.focused = false;
    await lifts(true, false);
    expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  });
});

describe("the size the cards' screens are read at", () => {
  // a1, with a2 right of it and four more stacked under a2: a1 is as tall as the five, so the
  // space under each for its name changes how tall a1's card is.
  const stacked: Tab = {
    id: "t1",
    name: "t1",
    panes: [
      pane("a1"),
      { ...pane("a2"), source: "a1", side: "right" },
      ...["a3", "a4", "a5", "a6"].map((id, index) => ({
        ...pane(id),
        source: `a${index + 2}`,
        side: "down" as const,
      })),
    ],
  };
  const sizes = (client: MachineClient) =>
    (client.panePreviews as jest.Mock<MachineClient["panePreviews"]>).mock.calls.map(
      ([, , size]) => size,
    );

  it("follows the space for names of the last canvas mounted for the Tab", async () => {
    const { client } = await open([stacked], { tab: "t1", zoom: {} });
    await settle();
    // Before a canvas lays out the Tab, the space the names take now: 26 points.
    const [before] = sizes(client);
    expect(before).toBeDefined();
    const sized = async (canvas: string, height: number | null, tab = "t1") => {
      await act(async () => session.bandShown(canvas, { tab, height }));
      await settle();
      return sizes(client).at(-1)!;
    };

    // Two canvases draw the Tab, as at a switch from a Pane screen. The older has laid it out,
    // with more space for the names than the window's tiles take, as on Android for names cut at
    // the canvas's narrower tiles. The newer has only mounted, and changes nothing yet.
    expect(await sized("older", null)).toEqual(before);
    const older = await sized("older", 26 + 400);
    expect(older.rows).toBeGreaterThan(before!.rows);
    expect(older.columns).toBe(before!.columns);
    expect(await sized("newer", null)).toEqual(older);

    // The newer lays out, and counts. The older lays out again after, at another width, which
    // changes nothing while the newer is there.
    const newer = await sized("newer", 26 + 100);
    expect(newer.rows).toBeLessThan(older.rows);
    expect(newer.rows).toBeGreaterThan(before!.rows);
    expect(await sized("older", 26 + 300)).toEqual(newer);

    // The newer goes, and the older counts.
    await act(async () => session.bandShown("newer", null));
    await settle();
    const left = sizes(client).at(-1)!;
    expect(left.rows).toBeGreaterThan(newer.rows);
    expect(left.rows).toBeLessThan(older.rows);

    // Laid out for another Tab, the canvas says nothing of this one's, which takes the space the
    // names take now again. Gone, it says nothing at all.
    expect(await sized("older", 26 + 400, "t2")).toEqual(before);
    expect(await sized("older", 26 + 400)).toEqual(older);
    await act(async () => session.bandShown("older", null));
    await settle();
    expect(sizes(client).at(-1)).toEqual(before);
  });
});

describe("a Pane screen that grows out of its tile", () => {
  const tabs = [tab("t1", "a1", "a2"), tab("t2", "b1", "b2")];
  // The system shows the tile's first growth two frames after its zoom starts.
  const start = async () => {
    await act(async () =>
      mockTransitionStart.forEach((each) => each({ data: { closing: false } })),
    );
    expect(session.named).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  };

  it("is named in the header once its growth shows, not as it is asked for", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: {} });
    await act(async () => session.onShow(null));
    // The tile is tapped: its Pane screen is the route on top at once.
    mockParams.paneId = "a1";
    await machine.rerender();
    expect(session.zoomed?.id).toBe("a1");
    expect(session.named).toBeNull();

    await start();
    expect(session.named?.id).toBe("a1");
  });

  it("is named after a while when its screen does not report", async () => {
    jest.useFakeTimers();
    try {
      const machine = await open(tabs, { tab: "t1", zoom: {} });
      await act(async () => session.onShow(null));
      mockParams.paneId = "a1";
      await machine.rerender();
      await act(async () => jest.advanceTimersByTime(700));
      expect(session.named).toBeNull();

      await act(async () => jest.advanceTimersByTime(100));
      expect(session.named?.id).toBe("a1");
    } finally {
      jest.useRealTimers();
    }
  });

  it("is named at once when it comes in with its Tab, under the slide's picture", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: { t2: "b1" } });
    await act(async () => session.onShow(null));
    await act(async () => session.switchTab("t2"));
    // The Workspace asks for the Pane screen, which fades in over the canvas that shows it.
    expect(mockRouter.push).toHaveBeenCalledWith(toPane("b1"));
    Object.assign(mockParams, { paneId: "b1", enter: "fade" });
    await machine.rerender();

    expect(session.named?.id).toBe("b1");
  });
});

describe("a Pane screen that slides in from the side its Pane split to", () => {
  // The mocked route is one a tile opened, whose start is reported two frames on.
  const starts = async () => {
    await act(async () =>
      mockTransitionStart.forEach((each) => each({ data: { closing: false } })),
    );
    await settle();
  };

  it("leaves the Pane it split from in the header until it moves", async () => {
    const machine = await open([tab("t1", "a1", "a2")], { tab: "t1", zoom: { t1: "a1" } });
    expect(session.named?.id).toBe("a1");
    await act(async () => machine.publish([tab("t1", "a1", "a3", "a2")]));
    // The new Pane's screen takes the place of the one it split from, and has yet to slide in.
    Object.assign(mockParams, { paneId: "a3", enter: "right" });
    await machine.rerender();
    expect(session.zoomed?.id).toBe("a3");
    expect(session.named?.id).toBe("a1");

    await starts();
    expect(session.named?.id).toBe("a3");
  });

  it("leaves the Workspace in the header until it moves, over the canvas of a Tab of one Pane", async () => {
    const machine = await open([tab("t1", "a1")], { tab: "t1", zoom: {} });
    await act(async () => session.onShow(null));
    await act(async () => machine.publish([tab("t1", "a1", "a2")]));
    Object.assign(mockParams, { paneId: "a2", enter: "down" });
    await machine.rerender();
    expect(session.zoomed?.id).toBe("a2");
    expect(session.named).toBeNull();

    await starts();
    expect(session.named?.id).toBe("a2");
  });
});

describe("Back, where Zoom Out was", () => {
  const tabs = [tab("t1", "a1", "a2")];

  it("is held from Zoom Out until the Pane screen starts out", async () => {
    await open(tabs, { tab: "t1", zoom: { t1: "a1" } });
    expect(mockBack.held).toBe(false);

    await act(async () => session.zoomOut());
    await act(async () => session.onShow(null));
    expect(mockBack.held).toBe(true);
    // The header shows Back from here on, as the Pane screen moves away, and Back works at once:
    // it waits neither for the zoom out's end, which iOS reports late, nor for a double tap.
    await act(async () => session.canvasBack());
    expect(session.named).toBeNull();
    expect(mockBack.held).toBe(false);
  });

  // The system starts a zoom out once the zoom in before it has settled.
  it("is held while a zoom out has yet to start", async () => {
    jest.useFakeTimers();
    try {
      await open(tabs, { tab: "t1", zoom: { t1: "a1" } });
      await act(async () => session.zoomOut());
      await act(async () => jest.advanceTimersByTime(400));
      await act(async () => session.onShow(null));
      expect(mockBack.held).toBe(true);

      await act(async () => session.canvasBack());
      expect(mockBack.held).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it("is held while a Pane screen has yet to start out of its tile", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: {} });
    await act(async () => session.onShow(null));
    mockParams.paneId = "a1";
    await machine.rerender();
    expect(mockBack.held).toBe(true);

    await act(async () =>
      mockTransitionStart.forEach((each) => each({ data: { closing: false } })),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(mockBack.held).toBe(false);
  });
});

describe("a tap on a pill the bar shows selected", () => {
  const tabs = [tab("t1", "a1", "a2"), tab("t2", "b1", "b2")];
  const view = { tab: "t1", zoom: { t1: "a1" } };
  const pops = () =>
    mockNavigation.dispatch.mock.calls.filter(
      ([action]) => (action as { type: string }).type === "POP",
    );

  it("zooms out of the selected Tab's Pane", async () => {
    await open(tabs, view);
    await act(async () => session.reselectTab("t1"));
    await settle();

    expect(pops()).toHaveLength(1);
  });

  // The bar shows a pill selected from its tap, before the Workspace has switched to its Tab.
  it("leaves the selected Tab on its Pane when the pill is another Tab's", async () => {
    await open(tabs, view);
    await act(async () => session.reselectTab("t2"));
    await settle();

    expect(pops()).toHaveLength(0);
    expect(session.zoomed?.id).toBe("a1");
  });

  // Tab B's pill, then the selected Tab A's again, before the switch to B has its picture: the
  // bar showed B selected, so it reports the tap on A as a selection.
  it("takes back a switch that waits for its picture, and stays on the selected Tab's Pane", async () => {
    staged = { moves: null, waits: [] };
    await open(tabs, view);
    await act(async () => session.switchTab("t2"));
    await act(async () => session.switchTab("t1"));
    await act(async () => staged!.waits!.splice(0).forEach((run) => run()));
    await settle();

    expect(pops()).toHaveLength(0);
    expect(session.tab?.id).toBe("t1");
    expect(session.zoomed?.id).toBe("a1");
  });

  // The stage turns a slide under way around for the switch back, which it knows by the Tabs.
  it("names the Tabs each switch goes between", async () => {
    staged = { moves: null };
    await open(tabs, view);
    stagedBetween.length = 0;
    await act(async () => session.switchTab("t2"));
    await act(async () => session.switchTab("t1"));

    expect(stagedBetween).toEqual([
      { from: "t1", to: "t2" },
      { from: "t2", to: "t1" },
    ]);
  });
});

describe("a Pane whose close is under way", () => {
  const tabs = [tab("t1", "a1", "a2"), tab("t2", "b1")];

  it("is not split, from its screen or from the canvas", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: { t1: "a1" } });
    await act(async () => session.commands.closePane(session.tab!, pane("a1")));
    expect(session.canSplit(pane("a1"))).toBe(false);
    expect(session.canSplit(pane("a2"))).toBe(true);

    await act(async () => session.split(pane("a1"), "right"));
    expect(machine.client.newPane).not.toHaveBeenCalled();
  });

  it("is not split while its Tab closes", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: {} }, "");
    await act(async () => session.commands.closeTab(session.tab!));
    expect(session.canSplit(pane("a2"))).toBe(false);

    await act(async () => session.split(pane("a2"), "down"));
    expect(machine.client.newPane).not.toHaveBeenCalled();
  });
});

describe("a Pane screen told to leave", () => {
  const tabs = [tab("t1", "a1", "a2")];
  const pops = () =>
    mockNavigation.dispatch.mock.calls.filter(
      ([action]) => (action as { type: string }).type === "POP",
    );

  // Asked for in the same change as the way out, the pop would go the way the screen came in.
  it("waits for the way out before the pop when it leaves at once", async () => {
    const machine = await open([...tabs, tab("t2", "b1")], { tab: "t1", zoom: { t1: "a1" } });
    mockLeaving.held = true;
    // Its Pane closes: the Workspace takes the screen away, faded.
    await act(async () => machine.publish([tab("t1", "a2"), tab("t2", "b1")]));
    await settle();
    expect(mockNavigation.setParams).toHaveBeenCalledWith({ leaving: "fade" });
    expect(pops()).toHaveLength(0);

    // The screen renders with the param, and pops a frame later.
    await act(async () => mockLeaving.show("fade"));
    await settle();
    expect(pops()).toHaveLength(1);
  });

  // A busy UI thread has not given the system's screen the way out a frame later.
  it("waits for the UI thread to take the way out before the pop", async () => {
    const machine = await open([...tabs, tab("t2", "b1")], { tab: "t1", zoom: { t1: "a1" } });
    mockUi.busy = true;
    await act(async () => machine.publish([tab("t1", "a2"), tab("t2", "b1")]));
    await settle();
    expect(mockNavigation.setParams).toHaveBeenCalledWith({ leaving: "fade" });
    expect(pops()).toHaveLength(0);

    await act(async () => mockUi.free());
    expect(pops()).toHaveLength(1);
  });
});

describe("the Pane screen that has come all the way in", () => {
  it("is the Pane on top once its push ends, and none once the canvas shows", async () => {
    await open([tab("t1", "a1", "a2")], { tab: "t1", zoom: { t1: "a1" } });
    expect(session.settled).toBeNull();

    await act(async () => mockTransitionEnd.forEach((end) => end({ data: { closing: false } })));
    expect(session.settled).toBe("a1");

    await act(async () => session.onShow(null));
    expect(session.settled).toBeNull();
  });
});

describe("a link that opens the app on a Workspace", () => {
  const tabs = [tab("t1", "a1", "a2")];
  const view = { tab: "t1", zoom: {} };

  it("shows the Machine's state until its first list has the Workspace", async () => {
    const machine = await open(tabs, view, "", true);
    expect(session.view).toMatchObject({
      kind: "unreachable",
      state: "reconnecting",
      workspace: { id: "w", name: "" },
    });
    expect(mockNavigation.goBack).not.toHaveBeenCalled();

    await act(async () => machine.publish(tabs));
    expect(session.view).toMatchObject({ kind: "tabs", workspace: { name: "api" } });
    expect(session.tab?.id).toBe("t1");
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
  });

  it("leaves for Home once the Machine's first list has no such Workspace", async () => {
    const machine = await open(tabs, view, "", true);
    await act(async () => machine.list("connected", []));

    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
  });
});

describe("a link that opens the app on a Pane", () => {
  const tabs = [tab("t1", "a1", "a2"), tab("t2", "b1", "b2")];
  const pops = () =>
    mockNavigation.dispatch.mock.calls.filter(
      ([action]) => (action as { type: string }).type === "POP",
    );

  it("stays on its Pane once the Machine's first list has it, with no zoom saved", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: {} }, "a2", true);
    await act(async () => machine.publish(tabs));
    await settle();

    expect(pops()).toHaveLength(0);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(session.tab?.id).toBe("t1");
    expect(session.zoomed?.id).toBe("a2");
  });

  it("selects the Pane's own Tab over the one saved as selected, and its saved zoom", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: { t1: "a1" } }, "b2", true);
    await act(async () => machine.publish(tabs));
    await settle();

    expect(pops()).toHaveLength(0);
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(session.tab?.id).toBe("t2");
    expect(session.zoomed?.id).toBe("b2");
  });

  it("goes to the canvas when the Machine's first list has no such Pane", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: {} }, "gone", true);
    await act(async () => machine.publish(tabs));
    await settle();

    expect(pops()).toHaveLength(1);
    expect(session.tab?.id).toBe("t1");
  });

  it("leaves the Tab to the person once its Pane has been taken up", async () => {
    const machine = await open(tabs, { tab: "t1", zoom: {} }, "b2", true);
    await act(async () => machine.publish(tabs));
    await act(async () => session.switchTab("t1"));
    // The Machine lists the Pane anew, and its screen, still on top, reports itself again.
    await act(async () =>
      machine.publish(tabs.map((each) => tab(each.id, ...each.panes.map((pane) => pane.id)))),
    );

    expect(session.tab?.id).toBe("t1");
  });
});

describe("New Worktree from the Workspace's own row", () => {
  const main = { root: "~/api", path: "~/api", name: "main", main: true };
  const tabs = [{ ...tab("t1", "a1", "a2") }];
  const toForm = expect.objectContaining({ pathname: "/new-worktree/[machineId]/[workspaceId]" });
  const openInRepository = async () => {
    const machine = await open(tabs, { tab: "t1", zoom: {} });
    await act(async () => machine.list("connected", [{ ...workspace(tabs), worktree: main }]));
  };

  it("closes the Workspaces sheet, and opens the form once the sheet has gone", async () => {
    await openInRepository();
    await act(async () => session.openWorkspaces());
    await act(async () => session.worktreeMenu(session.row)!.newWorktree.onPress!());
    // The sheet is a window of its own: a form opened now would be under it.
    expect(session.sheet).toBe(false);
    expect(mockRouter.navigate).not.toHaveBeenCalled();

    await act(async () => session.sheetGone());
    expect(mockRouter.navigate).toHaveBeenCalledTimes(1);
    expect(mockRouter.navigate).toHaveBeenCalledWith(toForm);
  });

  it("opens no form under a sheet opened again on its way down", async () => {
    await openInRepository();
    await act(async () => session.openWorkspaces());
    await act(async () => session.worktreeMenu(session.row)!.newWorktree.onPress!());
    await act(async () => session.openWorkspaces());
    await act(async () => session.sheetGone());
    await act(async () => session.closeWorkspaces());
    await act(async () => session.sheetGone());

    expect(mockRouter.navigate).not.toHaveBeenCalled();
  });

  it("opens the form at once with no sheet up", async () => {
    await openInRepository();
    await act(async () => session.worktreeMenu(session.row)!.newWorktree.onPress!());

    expect(mockRouter.navigate).toHaveBeenCalledWith(toForm);
  });
});

// The bar shows again around a sheet the person has let go of on its way down. The system reports
// that sheet gone, and then its close, while it was still asked for.
describe("the Workspaces button, tapped as the person takes the sheet down", () => {
  const tabs = [tab("t1", "a1", "a2")];
  const view = { tab: "t1", zoom: {} };
  const frames = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

  it("brings the sheet up again once the first has gone", async () => {
    await open(tabs, view);
    await act(async () => session.openWorkspaces());
    await act(async () => session.openWorkspaces());
    expect(session.sheet).toBe(true);

    await act(async () => session.sheetGone());
    await act(async () => session.closeWorkspaces());
    expect(session.sheet).toBe(false);
    await frames();
    expect(session.sheet).toBe(true);
  });

  it("leaves a sheet down that was not asked for again", async () => {
    await open(tabs, view);
    await act(async () => session.openWorkspaces());
    await act(async () => session.sheetGone());
    await act(async () => session.closeWorkspaces());
    await frames();

    expect(session.sheet).toBe(false);
  });

  it("brings the sheet up once, and takes a switch from it", async () => {
    await open(tabs, view);
    await act(async () => session.openWorkspaces());
    await act(async () => session.openWorkspaces());
    await act(async () => session.sheetGone());
    await act(async () => session.closeWorkspaces());
    await frames();
    // The second sheet goes down as any other, and stays down.
    await act(async () => session.sheetGone());
    await act(async () => session.closeWorkspaces());
    await frames();

    expect(session.sheet).toBe(false);
  });
});
