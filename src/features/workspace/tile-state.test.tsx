import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect, type ReactNode, type Ref } from "react";

import { MachinesProvider } from "@/shared/machines/client";
import {
  noScreen,
  type MachineClient,
  type MachinesSnapshot,
  type Pane,
  type PaneScreen,
  type Tab,
} from "@/shared/machines/model";

import { cancelGrowth, dropGrownCover, growingPaneNow } from "./growing-pane";
// The iOS canvas, as Jest renders for iOS.
import CanvasScreen from "./screen";
import { SavedViewsProvider } from "./saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "./session";
import { ContentSlideProvider, SlideStage } from "./slide-stage";
import { PREVIEW_EVERY, SHOWN_WAIT } from "./use-pane-previews";

// The canvas's mocks, as `pane-zoom-out.test.tsx` has them: the Workspace's stack and its native
// views, which place nothing in the window here.
let mockLaidOut = false;
// The Pane route's `leaving` param, which the route renders with once `setParams` has set it.
const mockLeaving = { value: undefined as string | undefined, told: new Set<() => void>() };
const mockStackState = { key: "workspace-stack" };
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
  // The stack's state stands until a screen is pushed, which no test here does.
  getState: () => mockStackState,
  addListener: () => () => {},
};
const mockParams: Record<string, string> = {};

// The link's own press, which no tap on a tile reaches.
const mockLinkPressed = jest.fn();
// What the canvas pushed onto the Workspace's stack.
const mockPush = jest.fn<(href: { params: { paneId: string; enter?: string } }) => void>();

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
  const { Children, cloneElement, isValidElement, useEffect, useSyncExternalStore } =
    jest.requireActual<typeof import("react")>("react");
  const { View: MockView } = jest.requireActual<typeof import("react-native")>("react-native");
  // The link's native view takes no room (`display: contents`), and VoiceOver reaches no view
  // inside it. It hands the link's press down to its one child, as the link's slot does.
  function Trigger({ children, onPress }: { children: ReactNode; onPress?: () => void }) {
    const child = Children.only(children);
    return (
      <MockView testID="link-trigger" style={{ display: "contents" }}>
        {isValidElement(child) ? cloneElement(child, { onPress } as object) : child}
      </MockView>
    );
  }
  // The link's own press would open the Pane at once: the tile takes the tap in its place.
  function MockLink({ children }: { children: ReactNode }) {
    const trigger = Children.toArray(children).find(
      (child) => isValidElement(child) && child.type === Trigger,
    );
    return isValidElement(trigger)
      ? cloneElement(trigger, { onPress: () => mockLinkPressed() } as object)
      : null;
  }
  const subscribe = (tell: () => void) => {
    mockLeaving.told.add(tell);
    return () => void mockLeaving.told.delete(tell);
  };
  return {
    useLocalSearchParams: () => ({
      ...mockParams,
      leaving: useSyncExternalStore(subscribe, () => mockLeaving.value),
    }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), navigate: jest.fn() }),
    useNavigation: () => mockNavigation,
    useRoute: () => ({ key: "pane-route", params: mockParams }),
    useIsFocused: () => true,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
    usePreventRemove: () => {},
    usePreventZoomTransitionDismissal: () => {},
    Color: { ios: new Proxy({}, { get: () => "#000" }), android: {} },
    // The menu is the system's.
    Link: Object.assign(MockLink, { Trigger, Menu: () => null, MenuAction: () => null }),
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
      useImperativeHandle(ref, () => {
        const place = () => {
          const { width = 0, height = 0 } = (props.style ?? {}) as {
            width?: number;
            height?: number;
          };
          return mockLaidOut
            ? { x: 16, y: 220, width, height }
            : { x: 0, y: 0, width: 0, height: 0 };
        };
        return {
          measureInWindow: (done: (...place: number[]) => void) => {
            const { x, y, width, height } = place();
            done(x, y, width, height);
          },
          // A view of no set size, as the canvas's stage, fills a window of 400 x 700 points.
          getBoundingClientRect: () => {
            const { x, y, width, height } = place();
            return mockLaidOut
              ? { x, y, width: width || 400, height: height || 700 }
              : { x, y, width, height };
          },
        };
      });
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
  const stack = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Button: MockButton,
    HStack: stack,
    Image: () => null,
    Text: () => null,
    VStack: stack,
    ZStack: MockZStack,
  };
});
jest.mock(
  "@expo/ui/swift-ui/modifiers",
  () =>
    new Proxy(
      {
        shapes: { circle: () => ({}), rectangle: () => ({}), roundedRectangle: () => ({}) },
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
  const { useEffect, useImperativeHandle, useRef } =
    jest.requireActual<typeof import("react")>("react");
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
    // Reads the shared values every frame, as the UI thread does, and reacts to a change.
    useAnimatedReaction: <T,>(read: () => T, react: (now: T, was: T | null) => void) => {
      const latest = useRef({ read, react });
      useEffect(() => {
        latest.current = { read, react };
      });
      useEffect(() => {
        let was: T | null = null;
        const timer = setInterval(() => {
          const now = latest.current.read();
          if (now !== was) latest.current.react(now, was);
          was = now;
        }, 16);
        return () => clearInterval(timer);
      }, []);
    },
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
    newPane: mockNewPane,
  } as unknown as MachineClient;
}

// The Machine never answers a New Pane here.
const mockNewPane = jest.fn(() => new Promise<never>(() => {}));

// The canvas's session as of its last render.
const shown: { session: WorkspaceSession | null } = { session: null };

function Canvas() {
  const session = useWorkspace();
  useEffect(() => {
    shown.session = session;
  });
  return <CanvasScreen session={session} />;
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

type Element = ReturnType<typeof screen.getByRole>;

/** The views around `element`, from its parent out. */
function around(element: Element) {
  const views: Element[] = [];
  for (let view = element.parent; view !== null; view = view.parent) views.push(view);
  return views;
}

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
    // The link's views take no room, and VoiceOver reaches nothing inside them: the tile's element
    // sits around them, not in them.
    expect(around(tile).filter((view) => view.props.style?.display === "contents")).toEqual([]);
    expect(tile.queryAll((each) => each.props.testID === "link-trigger")).toHaveLength(1);
    // Nothing inside the tile is an element of its own: the tile speaks for all of it.
    expect(tile.queryAll((each) => each.props.accessible === true)).toHaveLength(0);
    // Close is a separate element, beside the tile and not in it.
    const close = screen.getByRole("button", { name: `Close Pane, ${name}` });
    expect(around(close)).not.toContain(tile);
  }
  expect(screen.getByRole("button", { name: "a2" }).props.accessibilityValue).toMatchObject({
    text: "Terminal Session Ended. The shell exited with code 1.",
  });
});

// VoiceOver taps the middle of an element it activates, unless the element answers itself. The
// middle of a tile can be under the bars, or off screen, where that tap opens something else.
// A tile there has no place in the window to grow from, so its Pane's screen fades in.
it("opens a tile's Pane when VoiceOver activates the tile, wherever the tile is", async () => {
  await renderCanvas(() => ({ a1: live, a2: noScreen("ended") }));

  await fireEvent(screen.getByRole("button", { name: "a2" }), "accessibilityTap");
  await act(async () => jest.runOnlyPendingTimers());
  expect(mockPush.mock.calls.map(([href]) => href.params)).toEqual([
    expect.objectContaining({ paneId: "a2", enter: "fade" }),
  ]);
  expect(mockLinkPressed).not.toHaveBeenCalled();
  expect(mockNewPane).not.toHaveBeenCalled();
});

// Two taps before the stack has taken the first would leave two Pane screens on it.
it("opens one Pane's screen for taps that come before the stack has taken the first", async () => {
  await renderCanvas(() => ({ a1: live, a2: live }));

  await fireEvent(screen.getByRole("button", { name: "a2" }), "accessibilityTap");
  await fireEvent(screen.getByRole("button", { name: "a1" }), "accessibilityTap");
  expect(mockPush.mock.calls.map(([href]) => href.params.paneId)).toEqual(["a2"]);
});

const grownInto = (paneId: string) => [expect.objectContaining({ paneId, enter: "none" })];

// A tile with a place in the window grows over the canvas, and its Pane's screen opens once the
// card is there.
it("grows a tile's card over the canvas, then opens its Pane's screen once", async () => {
  await renderCanvas(() => ({ a1: live, a2: live }));
  mockLaidOut = true;

  await fireEvent(screen.getByRole("button", { name: "a2" }), "accessibilityTap");
  expect(mockPush).not.toHaveBeenCalled();
  // VoiceOver reaches no tile under the card meanwhile.
  expect(screen.queryByRole("button", { name: "a1" })).toBeNull();

  await act(async () => jest.advanceTimersByTime(200));
  expect(mockPush.mock.calls.map(([href]) => href.params)).toEqual(grownInto("a2"));
  await act(async () => jest.advanceTimersByTime(400));
  expect(mockPush).toHaveBeenCalledTimes(1);
});

// Zoom Out and a Tab picked while a card grows take it away, as `dropGrownCover` does.
it("opens no screen for a growing card that gave way", async () => {
  await renderCanvas(() => ({ a1: live, a2: live }));
  mockLaidOut = true;

  await fireEvent(screen.getByRole("button", { name: "a2" }), "accessibilityTap");
  expect(growingPaneNow()?.id).toBe("a2");
  await act(async () => void dropGrownCover());
  expect(growingPaneNow()).toBeNull();

  await act(async () => jest.advanceTimersByTime(2000));
  expect(mockPush).not.toHaveBeenCalled();
  // The canvas takes the next tap.
  await fireEvent(screen.getByRole("button", { name: "a1" }), "accessibilityTap");
  await act(async () => jest.advanceTimersByTime(200));
  expect(mockPush.mock.calls.map(([href]) => href.params)).toEqual(grownInto("a1"));
});

// Zoom Out, and Back on Android, while a card covers the canvas with no screen on top yet.
it("sends a growing card back to its tile, and leaves one that has opened its screen", async () => {
  await renderCanvas(() => ({ a1: live, a2: live }));
  mockLaidOut = true;
  // With no card, the press is not this one's to answer.
  expect(cancelGrowth()).toBe(false);

  await fireEvent(screen.getByRole("button", { name: "a2" }), "accessibilityTap");
  let answered = false;
  await act(async () => void (answered = cancelGrowth()));
  expect(answered).toBe(true);
  expect(growingPaneNow()).toBeNull();
  await act(async () => jest.advanceTimersByTime(2000));
  expect(mockPush).not.toHaveBeenCalled();

  await fireEvent(screen.getByRole("button", { name: "a1" }), "accessibilityTap");
  await act(async () => jest.advanceTimersByTime(200));
  expect(mockPush.mock.calls.map(([href]) => href.params)).toEqual(grownInto("a1"));
  // Its screen is on its way in: the card stays over the canvas until it is.
  await act(async () => void (answered = cancelGrowth()));
  expect(answered).toBe(true);
  expect(growingPaneNow()?.id).toBe("a1");
  expect(screen.queryByRole("button", { name: "a2" })).toBeNull();
});

// The card can come to rest after the press and before the canvas draws without it.
it("opens no screen for a card that comes to rest in the same turn it gave way", async () => {
  await renderCanvas(() => ({ a1: live, a2: live }));
  mockLaidOut = true;

  await fireEvent(screen.getByRole("button", { name: "a2" }), "accessibilityTap");
  await act(async () => {
    cancelGrowth();
    jest.advanceTimersByTime(200);
  });
  await act(async () => jest.advanceTimersByTime(2000));
  expect(mockPush).not.toHaveBeenCalled();
});

// The tile draws at the size it opened at while its Pane's screen is over it, and again after.
it("keeps drawing a tile whose Pane's screen opened over it", async () => {
  await renderCanvas(() => ({ a1: live, a2: live }));
  await fireEvent(screen.getByRole("button", { name: "a2" }), "accessibilityTap");
  await act(async () => jest.runOnlyPendingTimers());

  const shows = { zooms: false, slides: false, out: "stage" as const, leave: () => {} };
  await act(async () => shown.session?.onShow({ id: "a2", pane: pane("a2"), ...shows }));
  expect(shown.session?.zoomed?.id).toBe("a2");
  expect(screen.getAllByRole("button", { name: "a2" })).toHaveLength(1);

  await act(async () => shown.session?.onShow(null));
  await act(async () => jest.advanceTimersByTime(1000));
  expect(screen.getAllByRole("button", { name: "a2" })).toHaveLength(1);
});

it("splits a tile's Pane when VoiceOver activates the tile while a split waits", async () => {
  await renderCanvas(() => ({ a1: live, a2: noScreen("ended") }));
  await act(async () => shown.session?.pickSplit("down"));

  await fireEvent(screen.getByRole("button", { name: "a1" }), "accessibilityTap");
  await act(async () => jest.runOnlyPendingTimers());
  expect(mockNewPane).toHaveBeenCalledTimes(1);
  expect(mockNewPane.mock.calls[0]).toEqual([
    expect.any(String),
    expect.objectContaining({ id: "w" }),
    expect.objectContaining({ id: "t1" }),
    expect.objectContaining({ id: "a1" }),
    "down",
    false,
  ]);
  expect(mockPush).not.toHaveBeenCalled();
});
