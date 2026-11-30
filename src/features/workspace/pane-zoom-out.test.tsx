import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { use, useEffect, type ReactNode, type Ref } from "react";

import { MachinesProvider } from "@/shared/machines/client";
import type { MachineClient, MachinesSnapshot, Pane, Tab } from "@/shared/machines/model";

import { SlideContext, type Slide } from "./content-slide";
import PaneRoute from "./pane-route";
// The iOS canvas, as Jest renders for iOS.
import CanvasScreen from "./screen";
import { SavedViewsProvider } from "./saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "./session";
import { ContentSlideProvider, SlideStage } from "./slide-stage";

// The Workspace's stack, with the Pane route of a split on top. The canvas under it, never shown,
// places its tiles in the window only once the Pane route is popped.
let mockLaidOut = false;
const mockNavigation = {
  isFocused: () => true,
  setOptions: jest.fn(),
  setParams: jest.fn(),
  dispatch: jest.fn((action: { type: string }) => {
    if (action.type === "POP") mockLaidOut = true;
  }),
  goBack: jest.fn(),
  getState: () => ({ key: "workspace-stack" }),
  addListener: () => () => {},
};
const mockParams: Record<string, string> = {};

jest.mock("expo-router", () => {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  return {
    useLocalSearchParams: () => mockParams,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), navigate: jest.fn() }),
    useNavigation: () => mockNavigation,
    useRoute: () => ({ key: "pane-route", params: mockParams }),
    useIsFocused: () => true,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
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
// The SwiftUI views draw natively; their children and their place are what count here.
jest.mock("@expo/ui", () => ({
  Host: ({ children }: { children?: ReactNode }) => children ?? null,
}));
jest.mock("@expo/ui/swift-ui", () => {
  const passing = ({ children }: { children?: ReactNode }) => children ?? null;
  return { Button: passing, Image: () => null, Text: () => null, ZStack: passing };
});
jest.mock(
  "@expo/ui/swift-ui/modifiers",
  () =>
    new Proxy(
      { shapes: { circle: () => ({}) } },
      {
        get: (target, name) => (name in target ? target[name as "shapes"] : () => ({})),
      },
    ),
);
jest.mock("./components/ios/pane-snapshot", () => ({ PaneSnapshot: () => null }));
jest.mock("./terminal", () => ({ useTerminalColors: () => ({ background: "#fff" }) }));
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItem: async () => {} },
}));
jest.mock("./pane-screen", () => ({ __esModule: true, default: () => null }));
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
    Easing: { inOut: (curve: unknown) => curve, cubic: () => 0, bezier: () => 0 },
    FadeOut: { duration: () => ({}) },
    LinearTransition: { duration: () => ({}) },
    LayoutAnimationConfig: ({ children }: { children: ReactNode }) => children,
    cancelAnimation: () => {},
    useSharedValue: (value: unknown) => useRef({ value }).current,
    useAnimatedStyle: () => ({}),
    withTiming: (to: number) => to,
    withSpring: (to: number) => to,
  };
});
jest.mock("react-native-worklets", () => ({
  scheduleOnRN: (run: () => void) => run(),
  scheduleOnUI: (run: () => void) => run(),
}));

const pane = (id: string): Pane => ({
  id,
  name: id,
  source: null,
  side: "right",
  running: false,
  controlledElsewhere: false,
});

const tab = (id: string, ...panes: string[]): Tab => ({
  id,
  name: id,
  worktree: null,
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
        workspaces: [{ ...workspace, repository: null }],
      },
    ],
  } as unknown as MachinesSnapshot;
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    panePreviews: jest.fn(async () => ({})),
  } as unknown as MachineClient;
}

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
    // The stack says the canvas is on top; the picture covers it until then.
    expect(slide).toBeNull();
    await act(async () => canvasShown());
    for (let frame = 0; frame < 4; frame += 1) {
      await act(async () => jest.advanceTimersByTime(16));
    }

    expect(mockNavigation.setParams).toHaveBeenCalledWith({ leaving: "zoom" });
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "POP" }));
    // The tile's snapshot, 100 points above its place in the window, as the stage's content is.
    expect(slide).toMatchObject({ kind: "shrink", tile: { x: 16, y: 120 } });
    expect(slide?.kind === "shrink" && slide.tile!.width).toBeGreaterThan(0);
  },
);
