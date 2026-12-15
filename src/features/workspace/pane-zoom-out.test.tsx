import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { use, useEffect, type ReactNode, type Ref } from "react";

import { MachinesProvider } from "@/shared/machines/client";
import {
  noScreen,
  type MachineClient,
  type MachinesSnapshot,
  type Pane,
  type Tab,
} from "@/shared/machines/model";

import { SlideContext, type Slide } from "./content-slide";
import PaneRoute from "./pane-route";
// The iOS canvas, as Jest renders for iOS.
import CanvasScreen from "./screen";
import { SavedViewsProvider } from "./saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "./session";
import { ContentSlideProvider, SlideStage } from "./slide-stage";
import { cardZoom, largestZoom } from "./snapshot";

// The Workspace's stack, with the Pane route of a split on top. The canvas under it, never shown,
// places its tiles in the window only once the Pane route is popped.
let mockLaidOut = false;
// The Pane route's `leaving` param, which the route renders with once `setParams` has set it.
const mockLeaving = { value: undefined as string | undefined, told: new Set<() => void>() };
const mockNavigation = {
  isFocused: () => true,
  setOptions: jest.fn(),
  setParams: jest.fn((params: { leaving?: string }) => {
    mockLeaving.value = params.leaving;
    mockLeaving.told.forEach((tell) => tell());
  }),
  dispatch: jest.fn((action: { type: string }) => {
    if (action.type === "POP") mockLaidOut = true;
  }),
  goBack: jest.fn(),
  getState: () => ({ key: "workspace-stack" }),
  addListener: () => () => {},
};
const mockParams: Record<string, string> = {};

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
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), navigate: jest.fn() }),
    useNavigation: () => mockNavigation,
    useRoute: () => ({ key: "pane-route", params: mockParams }),
    useIsFocused: () => true,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    usePreventRemove: () => {},
    usePreventZoomTransitionDismissal: () => {},
    Color: { ios: new Proxy({}, { get: () => "#000" }), android: {} },
    // The tile's link draws its child; the zoom and the menu are the system's.
    Link: Object.assign(({ children }: { children: ReactNode }) => children, {
      Trigger: ({ children }: { children: ReactNode }) => children,
      AppleZoom: ({ children }: { children: ReactNode }) => children,
      Menu: () => null,
      MenuAction: () => null,
    }),
  };
});
// Every native view's place in the window: none until the canvas is on top, then the views of a
// tile's size sit at (16, 220).
jest.mock("react-native/Libraries/Components/View/View", () => {
  const { useImperativeHandle } = jest.requireActual<typeof import("react")>("react");
  const { default: ActualView } = jest.requireActual<{ default: (props: object) => ReactNode }>(
    "react-native/Libraries/Components/View/View",
  );
  return {
    __esModule: true,
    default: function MockNativeView({
      ref,
      ...props
    }: {
      ref?: Ref<object>;
      style?: { width?: number; height?: number };
    }) {
      useImperativeHandle(ref, () => ({
        measureInWindow: (done: (...place: number[]) => void) => {
          const { width = 0, height = 0 } = (props.style ?? {}) as {
            width?: number;
            height?: number;
          };
          return mockLaidOut ? done(16, 220, width, height) : done(0, 0, 0, 0);
        },
      }));
      return <ActualView {...props} />;
    },
  };
});
// The SwiftUI views draw natively; their children and their place are what count here. A view
// says it has appeared when the test has the system draw the tiles.
const mockAppears = new Set<() => void>();
const mockDisappears = new Set<() => void>();
jest.mock("@expo/ui", () => ({
  Host: ({ children }: { children?: ReactNode }) => children ?? null,
}));
jest.mock("@expo/ui/swift-ui", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  const passing = ({ children }: { children?: ReactNode }) => children ?? null;
  function MockZStack({
    children,
    modifiers = [],
  }: {
    children?: ReactNode;
    modifiers?: { onAppear?: () => void; onDisappear?: () => void }[];
  }) {
    const appear = modifiers.find((each) => each.onAppear !== undefined)?.onAppear;
    const disappear = modifiers.find((each) => each.onDisappear !== undefined)?.onDisappear;
    useEffect(() => {
      if (appear === undefined || disappear === undefined) return;
      mockAppears.add(appear);
      mockDisappears.add(disappear);
      return () => {
        mockAppears.delete(appear);
        mockDisappears.delete(disappear);
      };
    }, [appear, disappear]);
    return children ?? null;
  }
  return {
    Button: passing,
    HStack: passing,
    Image: () => null,
    Text: () => null,
    VStack: passing,
    ZStack: MockZStack,
  };
});
jest.mock(
  "@expo/ui/swift-ui/modifiers",
  () =>
    new Proxy(
      {
        shapes: { circle: () => ({}), rectangle: () => ({}), roundedRectangle: () => ({}) },
        onAppear: (handler: () => void) => ({ onAppear: handler }),
        onDisappear: (handler: () => void) => ({ onDisappear: handler }),
      } as Record<string, unknown>,
      {
        get: (target, name) => (name in target ? target[name as string] : () => ({})),
      },
    ),
);
jest.mock("./components/ios/pane-snapshot", () => ({ PaneSnapshot: () => null }));
const mockCell = { width: 7.8, height: 19 };
jest.mock("./terminal", () => ({
  useTerminalColors: () => ({ background: "#fff" }),
  useTerminalFontSize: () => 13,
  // A hook, as the real one is: a tile that called it on some renders only would break.
  usePageCell: () =>
    jest.requireActual<typeof import("react")>("react").useMemo(() => mockCell, []),
}));
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItem: async () => {} },
}));
jest.mock("./pane-screen", () => ({ __esModule: true, default: () => null }));
jest.mock("@/modules/edge-swipe", () => ({
  EdgeSwipe: ({ children }: { children: ReactNode }) => children,
  EdgeSwipeTarget: ({ children }: { children: ReactNode }) => children,
}));
// The picture shows at once, over a stage of 400 x 700 points.
jest.mock("@/modules/still", () => {
  const { useLayoutEffect, useImperativeHandle } =
    jest.requireActual<typeof import("react")>("react");
  return {
    StillSource: function MockSource({
      ref,
      children,
      onLayout,
    }: {
      ref: Ref<object>;
      children: ReactNode;
      onLayout: (event: object) => void;
    }) {
      useImperativeHandle(ref, () => ({ take: async () => {}, clear: async () => {} }));
      const layout = { nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } } };
      // Laid out once, as it mounts.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      useLayoutEffect(() => onLayout(layout), []);
      return children;
    },
    StillLayer: ({ children }: { children: ReactNode }) => children,
    StillPicture: () => null,
  };
});
// The stage's content is 100 points down the window.
jest.mock("react-native-reanimated", () => {
  const { useImperativeHandle, useRef } = jest.requireActual<typeof import("react")>("react");
  const { View: MockView } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    __esModule: true,
    default: {
      View: function MockAnimatedView({ ref, ...props }: { ref?: Ref<object> }) {
        useImperativeHandle(ref, () => ({
          measureInWindow: (done: (...place: number[]) => void) => done(0, 100, 400, 700),
        }));
        return <MockView {...props} />;
      },
    },
    Easing: {
      inOut: (curve: unknown) => curve,
      out: (curve: unknown) => curve,
      cubic: () => 0,
      bezier: () => 0,
    },
    FadeOut: { duration: () => ({}) },
    LinearTransition: { duration: () => ({}) },
    LayoutAnimationConfig: ({ children }: { children: ReactNode }) => children,
    cancelAnimation: () => {},
    useSharedValue: (value: unknown) => useRef({ value }).current,
    useAnimatedStyle: () => ({}),
    useAnimatedReaction: () => {},
    withTiming: (to: number) => to,
    withSpring: (to: number) => to,
  };
});
jest.mock("react-native-worklets", () => ({
  scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args),
  scheduleOnUI: (run: () => void) => run(),
}));

const pane = (id: string): Pane => ({
  id,
  name: id,
  source: null,
  side: "right",
  running: false,
});

const tab = (id: string, ...panes: string[]): Tab => ({
  id,
  name: id,
  panes: panes.map(pane),
});

/** A Machine that lists Workspace `w` with `tabs` and never changes. */
function fakeClient(machineId: string, tabs: Tab[]) {
  const workspace = { id: "w", name: "api", directory: "~/api", terminalSessions: 1, tabs };
  const snapshot = {
    starting: false,
    machines: [
      {
        id: machineId,
        name: "MacBook Pro",
        connection: "connected",
        workspaces: [{ ...workspace, worktree: null, group: null, missing: null }],
      },
    ],
  } as unknown as MachinesSnapshot;
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    // Each Pane's screen is 20 columns by 20 rows, small enough for a tile to draw it larger
    // than its tile text: the page meets the tile at the tile's own size.
    panePreviews: jest.fn(async (_machine: string, asks: readonly { pane: string }[]) =>
      Object.fromEntries(
        asks.map(({ pane }) => [pane, { ...noScreen("ended"), session: "live", ...GRID }]),
      ),
    ),
  } as unknown as MachineClient;
}

const GRID = { sourceColumns: 20, sourceRows: 20 };
const CELL = { width: 7.8, height: 19 };

/** The app's iOS canvas of the Workspace's selected Tab, with its tiles. */
function Canvas() {
  return <CanvasScreen session={useWorkspace()} />;
}

let session: WorkspaceSession;
let slide: Slide | null = null;
let canvasShown: () => void;
function Probe() {
  const current = useWorkspace();
  const context = use(SlideContext);
  const stage = context.stage;
  useEffect(() => {
    session = current;
    slide = stage?.slide ?? null;
    canvasShown = context.canvasShown;
  });
  return null;
}

let machines = 0;
beforeEach(() => {
  jest.useFakeTimers();
  mockLaidOut = false;
  mockAppears.clear();
  mockDisappears.clear();
  mockLeaving.value = undefined;
  slide = null;
  jest.clearAllMocks();
});

// The Pane screen a split brings in has no tile to zoom back into, so its picture shrinks into the
// new Pane's tile on the canvas under it.
it.each(["right", "down"])(
  "shrinks a Pane screen that came in by Split %s into its tile as the canvas lays out",
  async (side) => {
    const machineId = `mac-${(machines += 1)}`;
    Object.assign(mockParams, { machineId, workspaceId: "w", paneId: "a3", enter: side });
    await render(
      <ContentSlideProvider>
        <MachinesProvider client={fakeClient(machineId, [tab("t1", "a1", "a3")])}>
          <SavedViewsProvider>
            <WorkspaceProvider>
              <Probe />
              <SlideStage>
                <Canvas />
                <PaneRoute />
              </SlideStage>
            </WorkspaceProvider>
          </SavedViewsProvider>
        </MachinesProvider>
      </ContentSlideProvider>,
    );

    // The canvas has its size, so it draws its tiles.
    const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
    await fireEvent(canvas, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } },
    });
    await act(async () => session.zoomOut());
    // The stack says the canvas is on top, and then the system draws its tiles. The picture covers
    // the canvas until both.
    expect(slide).toBeNull();
    await act(async () => canvasShown());
    for (let frame = 0; frame < 4; frame += 1) {
      await act(async () => jest.advanceTimersByTime(16));
    }
    expect(slide).toBeNull();
    await act(async () => mockAppears.forEach((appear) => appear()));
    for (let frame = 0; frame < 4; frame += 1) {
      await act(async () => jest.advanceTimersByTime(16));
    }

    expect(mockNavigation.setParams).toHaveBeenCalledWith({ leaving: "zoom" });
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "POP" }));
    // The tile's snapshot, 100 points above its place in the window, as the stage's content is.
    expect(slide).toMatchObject({ kind: "shrink", tile: { x: 16, y: 120 } });
    expect(slide?.kind === "shrink" && slide.tile!.width).toBeGreaterThan(0);
    // It lands at the size the tile draws its text, which is not the tile text's.
    const drawn = slide?.kind === "shrink" ? slide.tile! : { width: 0, height: 0 };
    const zoom = cardZoom(drawn, GRID, CELL, 13);
    expect(zoom).not.toBeCloseTo(largestZoom(13));
    expect(slide).toMatchObject({ fit: { scale: zoom } });
  },
);

// A tile that does not say it is drawn is no target: the canvas may not show it yet.
it("fades the picture, and shrinks into nothing, when the tile is not drawn in time", async () => {
  const machineId = `mac-${(machines += 1)}`;
  Object.assign(mockParams, { machineId, workspaceId: "w", paneId: "a3", enter: "right" });
  await render(
    <ContentSlideProvider>
      <MachinesProvider client={fakeClient(machineId, [tab("t1", "a1", "a3")])}>
        <SavedViewsProvider>
          <WorkspaceProvider>
            <Probe />
            <SlideStage>
              <Canvas />
              <PaneRoute />
            </SlideStage>
          </WorkspaceProvider>
        </SavedViewsProvider>
      </MachinesProvider>
    </ContentSlideProvider>,
  );
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } },
  });
  await act(async () => session.zoomOut());
  // The tiles are laid out, and the stack never says the canvas is on top.
  await act(async () => jest.advanceTimersByTime(250));
  expect(slide).toBeNull();

  await act(async () => jest.advanceTimersByTime(100));
  expect(slide).toMatchObject({ kind: "shrink", tile: null });
});

// The canvas showed its tiles before the Pane screen covered it. Under that screen it is off
// screen, and the system draws its tiles again as it comes back.
it("waits for a tile that showed before to show again", async () => {
  const machineId = `mac-${(machines += 1)}`;
  Object.assign(mockParams, { machineId, workspaceId: "w", paneId: "a3", enter: "right" });
  await render(
    <ContentSlideProvider>
      <MachinesProvider client={fakeClient(machineId, [tab("t1", "a1", "a3")])}>
        <SavedViewsProvider>
          <WorkspaceProvider>
            <Probe />
            <SlideStage>
              <Canvas />
              <PaneRoute />
            </SlideStage>
          </WorkspaceProvider>
        </SavedViewsProvider>
      </MachinesProvider>
    </ContentSlideProvider>,
  );
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } },
  });
  await act(async () => mockAppears.forEach((appear) => appear()));
  await act(async () => mockDisappears.forEach((disappear) => disappear()));

  await act(async () => session.zoomOut());
  await act(async () => canvasShown());
  for (let frame = 0; frame < 4; frame += 1) {
    await act(async () => jest.advanceTimersByTime(16));
  }
  expect(slide).toBeNull();

  await act(async () => mockAppears.forEach((appear) => appear()));
  for (let frame = 0; frame < 4; frame += 1) {
    await act(async () => jest.advanceTimersByTime(16));
  }
  expect(slide).toMatchObject({ kind: "shrink", tile: { x: 16, y: 120 } });
});

/** The Workspace with the Pane route of `a3` on top of its canvas. */
const renderOnPane = (machineId: string, tabs = [tab("t1", "a1", "a3")]) =>
  render(
    <ContentSlideProvider>
      <MachinesProvider client={fakeClient(machineId, tabs)}>
        <SavedViewsProvider>
          <WorkspaceProvider>
            <Probe />
            <SlideStage>
              <Canvas />
              <PaneRoute />
            </SlideStage>
          </WorkspaceProvider>
        </SavedViewsProvider>
      </MachinesProvider>
    </ContentSlideProvider>,
  );

// The system zooms a screen back only into the tile it zoomed it from. A link from outside the
// app opens the Pane's screen with no tile behind it.
it("shrinks a Pane screen a link from outside the app opened into its tile", async () => {
  const machineId = `mac-${(machines += 1)}`;
  for (const name of Object.keys(mockParams)) delete mockParams[name];
  Object.assign(mockParams, { machineId, workspaceId: "w", paneId: "a3" });
  await renderOnPane(machineId);
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 700 } },
  });
  await act(async () => session.zoomOut());
  await act(async () => canvasShown());
  await act(async () => mockAppears.forEach((appear) => appear()));
  for (let frame = 0; frame < 4; frame += 1) {
    await act(async () => jest.advanceTimersByTime(16));
  }

  expect(mockNavigation.setParams).toHaveBeenCalledWith({ leaving: "zoom" });
  expect(slide).toMatchObject({ kind: "shrink", tile: { x: 16, y: 120 } });
});

it("leaves a Pane screen a tile opened to the system's zoom", async () => {
  const machineId = `mac-${(machines += 1)}`;
  for (const name of Object.keys(mockParams)) delete mockParams[name];
  Object.assign(mockParams, {
    machineId,
    workspaceId: "w",
    paneId: "a3",
    // As expo-router marks the route a tile's link opened: the zoom's source, and the route's key.
    __internal_expo_router_zoom_transition_source_id: "tile",
    __internal_expo_router_zoom_transition_screen_id: "pane-route",
  });
  await renderOnPane(machineId);
  await act(async () => session.zoomOut());

  expect(mockNavigation.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "POP" }));
  expect(mockNavigation.setParams).not.toHaveBeenCalled();
  expect(slide).toBeNull();
});
