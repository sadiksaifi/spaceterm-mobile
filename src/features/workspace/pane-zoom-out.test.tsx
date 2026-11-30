import { beforeEach, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { use, useEffect, type ReactNode, type Ref } from "react";

import { MachinesProvider } from "@/shared/machines/client";
import type { MachineClient, MachinesSnapshot, Pane, Tab } from "@/shared/machines/model";

import { SlideContext, useZoomTarget, type Slide, type ViewHandle } from "./content-slide";
import PaneRoute from "./pane-route";
import { SavedViewsProvider } from "./saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "./session";
import { ContentSlideProvider, SlideStage } from "./slide-stage";

// The Workspace's stack, with the Pane route of a split on top. The canvas under it lays out its
// tiles once the Pane route is popped, as a canvas that never showed does.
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
  };
});
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItem: async () => {} },
}));
jest.mock("./pane-screen", () => ({ __esModule: true, default: () => null }));
jest.mock("./screen", () => ({ __esModule: true, default: () => null }));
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
    Easing: { inOut: (curve: unknown) => curve, cubic: () => 0 },
    cancelAnimation: () => {},
    useSharedValue: (value: unknown) => useRef({ value }).current,
    useAnimatedStyle: () => ({}),
    withTiming: (to: number) => to,
    withSpring: (to: number) => to,
  };
});
jest.mock("react-native-worklets", () => ({ scheduleOnRN: () => {} }));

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

/** The canvas's tile of `pane`, at (16, 220) in the window once the canvas lays out. */
function Tile({ pane: id }: { pane: string }) {
  const target = useZoomTarget(id);
  useEffect(() =>
    target({
      measureInWindow: (done: (...place: number[]) => void) =>
        mockLaidOut ? done(16, 220, 180, 210) : done(0, 0, 0, 0),
    } as unknown as ViewHandle),
  );
  return null;
}

let session: WorkspaceSession;
let slide: Slide | null = null;
function Probe() {
  const current = useWorkspace();
  const stage = use(SlideContext).stage;
  useEffect(() => {
    session = current;
    slide = stage?.slide ?? null;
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
                <Tile pane="a3" />
                <PaneRoute />
              </SlideStage>
            </WorkspaceProvider>
          </SavedViewsProvider>
        </MachinesProvider>
      </ContentSlideProvider>,
    );

    await act(async () => session.zoomOut());
    for (let frame = 0; frame < 4; frame += 1) {
      await act(async () => jest.advanceTimersByTime(16));
    }

    expect(mockNavigation.setParams).toHaveBeenCalledWith({ leaving: "zoom" });
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "POP" }));
    expect(slide).toMatchObject({
      kind: "shrink",
      tile: { x: 16, y: 120, width: 180, height: 210 },
    });
  },
);
