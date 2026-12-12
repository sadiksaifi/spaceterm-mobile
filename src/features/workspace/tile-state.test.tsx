import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode, Ref } from "react";

import { MachinesProvider } from "@/shared/machines/client";
import {
  noScreen,
  type MachineClient,
  type MachinesSnapshot,
  type Pane,
  type PaneScreen,
  type Tab,
} from "@/shared/machines/model";

// The iOS canvas, as Jest renders for iOS.
import CanvasScreen from "./screen";
import { SavedViewsProvider } from "./saved-views";
import { useWorkspace, WorkspaceProvider } from "./session";
import { ContentSlideProvider, SlideStage } from "./slide-stage";
import { PREVIEW_EVERY, SHOWN_WAIT } from "./use-pane-previews";

// The canvas's mocks, as `pane-zoom-out.test.tsx` has them: the Workspace's stack and its native
// views, which place nothing in the window here.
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
  // A SwiftUI button is its own element to VoiceOver, named by its label modifier.
  function MockButton({ modifiers = [] }: { modifiers?: { accessibilityLabel?: string }[] }) {
    const { View: MockView } = jest.requireActual<typeof import("react-native")>("react-native");
    const label = modifiers.find((each) => each.accessibilityLabel !== undefined);
    return (
      <MockView
        accessible
        accessibilityRole="button"
        accessibilityLabel={label?.accessibilityLabel}
      />
    );
  }
  return { Button: MockButton, Image: () => null, Text: () => null, ZStack: MockZStack };
});
jest.mock(
  "@expo/ui/swift-ui/modifiers",
  () =>
    new Proxy(
      {
        shapes: { circle: () => ({}) },
        accessibilityLabel: (label: string) => ({ accessibilityLabel: label }),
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
  usePageCell: () => mockCell,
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

/** A Machine that lists Workspace `w` with one Tab of Panes `a1` and `a2`, whose reads `reads` answers. */
function fakeClient(machineId: string, reads: () => Readonly<Record<string, PaneScreen>>) {
  const tabs: Tab[] = [{ id: "t1", name: "t1", panes: [pane("a1"), pane("a2")] }];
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
    panePreviews: jest.fn(async () => reads()),
  } as unknown as MachineClient;
}

function Canvas() {
  return <CanvasScreen session={useWorkspace()} />;
}

let machines = 0;
beforeEach(() => {
  jest.useFakeTimers();
  mockLaidOut = false;
  mockAppears.clear();
  mockDisappears.clear();
  mockLeaving.value = undefined;
  jest.clearAllMocks();
});

const live = { ...noScreen("ended"), session: "live" as const, sourceColumns: 20, sourceRows: 20 };

/** The canvas of Panes `a1` and `a2`, laid out and shown, whose reads `reads` answers. */
async function renderCanvas(reads: () => Readonly<Record<string, PaneScreen>>) {
  const machineId = `mac-${(machines += 1)}`;
  Object.assign(mockParams, { machineId, workspaceId: "w" });
  await render(
    <ContentSlideProvider>
      <MachinesProvider client={fakeClient(machineId, reads)}>
        <SavedViewsProvider>
          <WorkspaceProvider>
            <SlideStage>
              <Canvas />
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
  await act(async () => jest.advanceTimersByTime(SHOWN_WAIT));
}

it("says on a tile what ended its Pane's Session, once the Machine says why", async () => {
  let ended = noScreen("ended");
  await renderCanvas(() => ({ a1: live, a2: ended }));

  // A Core that has not recorded why says only that it ended.
  const tile = () => screen.getByRole("button", { name: "a2" });
  expect(tile().props.accessibilityValue).toMatchObject({ text: "Terminal Session Ended" });
  // A tile with a screen has nothing more to say.
  expect(screen.getByRole("button", { name: "a1" }).props.accessibilityValue?.text).toBeUndefined();

  // Its next read says why, and the tile says so too.
  ended = noScreen("ended", { kind: "exited", code: 1 });
  await act(async () => jest.advanceTimersByTime(PREVIEW_EVERY));
  expect(tile().props.accessibilityValue).toMatchObject({
    text: "Terminal Session Ended. The shell exited with code 1.",
  });
});

// The link's native views take no room, and VoiceOver reaches no view inside them, so the
// element that speaks for the tile has to sit outside them, with the tile's size.
it("gives VoiceOver each tile as one element of its size, with Close beside it", async () => {
  const ended = noScreen("ended", { kind: "exited", code: 1 });
  await renderCanvas(() => ({ a1: live, a2: ended }));

  for (const name of ["a1", "a2"]) {
    const tiles = screen.getAllByRole("button", { name });
    expect(tiles).toHaveLength(1);
    const [tile] = tiles;
    expect(tile.props.accessible).toBe(true);
    expect(tile.props.style).toMatchObject({
      width: expect.any(Number),
      height: expect.any(Number),
    });
    // Nothing inside the tile is an element of its own: the tile speaks for all of it.
    expect(tile.queryAll((each) => each.props.accessible === true)).toHaveLength(0);
    // Close is a separate element, beside the tile and not in it.
    const close = screen.getByRole("button", { name: `Close Pane, ${name}` });
    expect(tile.queryAll((each) => each === close)).toHaveLength(0);
  }
  expect(screen.getByRole("button", { name: "a2" }).props.accessibilityValue).toMatchObject({
    text: "Terminal Session Ended. The shell exited with code 1.",
  });
});
