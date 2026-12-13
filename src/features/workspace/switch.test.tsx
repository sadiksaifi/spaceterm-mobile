import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { router, Stack, useIsFocused } from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useState, type ReactNode } from "react";

import WorkspaceLayout, {
  unstable_settings as workspaceSettings,
} from "@/app/workspace/[machineId]/[workspaceId]/_layout";
import type { HomeScreenProps } from "@/features/home/actions";
import HomeRoute from "@/features/home/route";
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

import { pruneCommands } from "./command-store";
import type { ContentSlide } from "./content-slide";
import { askSwitch, takeAction } from "./entry";
import { headerText } from "./frame-model";
import PaneRoute from "./pane-route";
import CanvasRoute from "./route";
import type { SavedViews } from "./saved-view-store";
import { SavedViewsProvider, useSavedViews } from "./saved-views";
import { useWorkspace, type WorkspaceSession } from "./session";

// The store and its expiry timer are module-wide, so a refusal left by one test keeps Jest open.
afterEach(() => pruneCommands({ starting: false, machines: [] }));

// Android's Back button and gesture, which reach the listeners last added first.
const mockBack: (() => boolean | null | undefined)[] = [];
// The line of a Pane's name as the system sets it at the default text size.
jest.mock("@/modules/text-metrics", () => {
  // Every name's line at the default text size.
  const lines = (count: number) => ({
    revision: 0,
    standard: 18,
    lines: Array.from({ length: count }, () => ({ height: 18, above: 0 })),
  });
  return {
    measureSwiftUI: (_style: string, _weight: string, texts: readonly string[]) =>
      lines(texts.length),
    measureCompose: (_typography: string, titles: readonly unknown[]) => lines(titles.length),
    textSizeRevision: () => 0,
    addTextSizeListener: () => ({ remove: () => {} }),
  };
});
jest.mock("react-native/Libraries/Utilities/BackHandler", () => ({
  __esModule: true,
  default: {
    exitApp: () => {},
    addEventListener: (_event: string, handler: () => boolean | null | undefined) => {
      mockBack.push(handler);
      return { remove: () => mockBack.splice(mockBack.indexOf(handler), 1) };
    },
  },
}));
const pressBack = () => [...mockBack].reverse().some((handler) => handler());

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItem: async () => {} },
}));
// The canvas and the Pane screen draw natively; the routes' part is reporting what shows. Each
// notes what it draws while its route is on top, with the Pane the header names.
const mockDrawn: string[] = [];
// What each route draws while another screen is over it.
const mockUnder: string[] = [];
// The swipe view around a Pane screen fills behind it with the terminal's background.
jest.mock("./terminal", () => ({
  useTerminalColors: () => ({ background: "#fff" }),
  useTerminalFontSize: () => 13,
}));
jest.mock("./screen", () => {
  const { useIsFocused } = jest.requireActual<typeof import("expo-router")>("expo-router");
  return {
    __esModule: true,
    default: function MockCanvas({ session }: { session: WorkspaceSession }) {
      if (useIsFocused()) mockDrawn.push(`canvas ${session.tab?.id} under ${session.zoomed?.id}`);
      else mockUnder.push(`canvas ${session.tab?.id}`);
      return null;
    },
  };
});
jest.mock("./pane-screen", () => {
  const { useIsFocused } = jest.requireActual<typeof import("expo-router")>("expo-router");
  return {
    __esModule: true,
    default: function MockPaneScreen({ session, pane }: { session: WorkspaceSession; pane: Pane }) {
      if (useIsFocused()) mockDrawn.push(`pane ${pane.id} under ${session.zoomed?.id}`);
      else mockUnder.push(`pane ${pane.id}`);
      return null;
    },
  };
});

// The app's Workspace layout, with its native frame and stage left out: the frame only notes the
// session, and the stage lets the test see and hold each switch's slide.
jest.mock("./frame", () => ({
  __esModule: true,
  default: function MockFrame({ children }: { children: ReactNode }) {
    return (
      <>
        <MockProbe />
        {children}
      </>
    );
  },
}));
jest.mock("./slide-stage", () => {
  const { SlideContext } = jest.requireActual<typeof import("./content-slide")>("./content-slide");
  return {
    ContentSlideProvider: ({ children }: { children: ReactNode }) => (
      <SlideContext
        value={{
          slide: mockSlide,
          stage: null,
          tiles: null,
          canvasShown: () => {},
          tileDrawn: () => {},
        }}
      >
        {children}
      </SlideContext>
    ),
    SlideStage: ({ children }: { children: ReactNode }) => children,
  };
});
// Home draws natively; its route's part is what a tap on a Workspace does.
let mockHome: HomeScreenProps;
jest.mock("@/features/home/screen", () => ({
  __esModule: true,
  default: (props: HomeScreenProps) => {
    mockHome = props;
    return null;
  },
}));

function pane(id: string): Pane {
  return { id, name: id, source: null, side: "right", running: false };
}

function workspace(id: string, tabs: Tab[], inRepository = false, grouped = false): Workspace {
  const root = `~/${id}`;
  const worktree = inRepository ? { root, path: root, name: "main", main: true } : null;
  return {
    id,
    name: id,
    directory: root,
    terminalSessions: 1,
    tabs,
    worktree,
    group: grouped ? { id: "g", name: "Group", namedAt: 1 } : null,
    missing: null,
  };
}

const tab = (id: string, ...panes: string[]): Tab => ({
  id,
  name: id,
  panes: panes.map(pane),
});

/**
 * A Machine with Workspaces `a`, `b` and `c`, each with a Tab of two Panes, of which `listed` are
 * listed. Each test gets its own
 * Machine, so the commands and grid state the app keeps do not carry over.
 */
let machines = 0;
function fakeClient() {
  const id = `mac-${(machines += 1)}`;
  let snapshot: MachinesSnapshot = { starting: false, machines: [] };
  const listeners = new Set<() => void>();
  const publish = (
    connection: ConnectionState,
    tabsOfA = [tab("ta", "a1", "a2")],
    listed = ["a", "b", "c"],
    inRepositories = false,
    grouped: readonly string[] = [],
  ) => {
    const all = [
      workspace("a", tabsOfA, inRepositories, grouped.includes("a")),
      workspace("b", [tab("tb", "b1", "b2")], inRepositories, grouped.includes("b")),
      workspace("c", [tab("tc", "c1", "c2")], inRepositories, grouped.includes("c")),
    ];
    const machine = {
      id,
      name: "MacBook Pro",
      connection,
      workspaces: all.filter(({ id: each }) => listed.includes(each)),
    };
    snapshot = { starting: false, machines: [machine as MachinesSnapshot["machines"][number]] };
    listeners.forEach((listener) => listener());
  };
  publish("connected");
  let answerSplit: (result: NewPaneResult) => void = () => {};
  const client = {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    newTab: jest.fn(() => new Promise<NewTabResult>(() => {})),
    newPane: jest.fn(() => new Promise<NewPaneResult>((resolve) => (answerSplit = resolve))),
    closeTab: jest.fn(async () => ({ kind: "done" })),
    closePane: jest.fn(async () => ({ kind: "done" })),
    connect: jest.fn(async () => {}),
    panePreviews: jest.fn(async () => ({})),
  } as unknown as MachineClient;
  return { id, client, publish, answerSplit: (result: NewPaneResult) => answerSplit(result) };
}

/** The session of each Workspace layout as it rendered last, by Workspace. */
const sessions = new Map<string, WorkspaceSession>();
let mounts: string[] = [];
let views: SavedViews;
/** The Workspaces whose canvas came on top, in order. */
let canvases: string[] = [];

/** The canvas route, noting each time it comes on top. */
function RecordedCanvas() {
  const focused = useIsFocused();
  const { workspaceId } = useWorkspace();
  useEffect(() => {
    if (focused) canvases.push(workspaceId);
  }, [focused, workspaceId]);
  return <CanvasRoute />;
}

/** The app's Home, with the saved views it reads. */
function Home() {
  const saved = useSavedViews();
  useEffect(() => {
    views = saved;
  });
  return <HomeRoute />;
}

/** The way each switch slid the content, with no slide drawn. */
let slides: (string | null)[] = [];
/**
 * The switches waiting for their picture, while a test holds them: the content changes only once
 * the picture covers it, a moment after the switch is asked.
 */
let held: (() => void)[] | null = null;
/** What the last switch asked to be told as its content starts to slide in. */
let slideStarts: (() => void) | undefined;
const mockSlide: ContentSlide = {
  move: (direction, apply, _between, onMoving) => {
    slides.push(direction);
    slideStarts = onMoving;
    if (held === null) apply();
    else held.push(() => void apply());
  },
  keep: () => {},
  // No picture is taken, so the Pane screen only leaves.
  zoomOut: (_pane, _fit, apply, moved) => {
    apply(false);
    moved?.();
  },
};

function MockProbe() {
  const session = useWorkspace();
  const saved = useSavedViews();
  useEffect(() => {
    sessions.set(session.workspaceId, session);
    views = saved;
  });
  // The Workspace this layout mounted with, which it keeps as another takes its place.
  const [mounted] = useState(session.workspaceId);
  useEffect(() => {
    mounts.push(mounted);
  }, [mounted]);
  return null;
}

async function open(client: MachineClient, url: string) {
  return renderRouter(
    {
      // Home sits under every route, as in the app's root layout.
      _layout: {
        default: () => (
          <MachinesProvider client={client}>
            <SavedViewsProvider>
              <Stack />
            </SavedViewsProvider>
          </MachinesProvider>
        ),
        unstable_settings: { anchor: "index" },
      },
      index: Home,
      "workspace/[machineId]/[workspaceId]/_layout": {
        default: WorkspaceLayout,
        unstable_settings: workspaceSettings,
      },
      "workspace/[machineId]/[workspaceId]/index": RecordedCanvas,
      "workspace/[machineId]/[workspaceId]/pane/[paneId]": PaneRoute,
      "settings/machines/[machineId]": () => null,
      "new-worktree/[machineId]/[workspaceId]": () => null,
    },
    { initialUrl: url },
  );
}

/** The Workspaces sheet's row of Workspace `to`, as Workspace `from` lists it. */
const rowOf = (from: string, to: string) =>
  sessions.get(from)!.rows.find((row) => row.workspace.id === to)!;

/** A Pane screen told to leave at once goes on the next frame. */
const nextFrame = () => act(async () => jest.advanceTimersByTime(100));

/** The Workspaces sheet's New Tab on Workspace `b`, from Workspace `a`. */
async function newTabInB() {
  await act(async () => sessions.get("a")!.alerts.handlers.onNewTab?.(rowOf("a", "b")));
  await nextFrame();
}

/** Switches from Workspace `from` to `to` in the Workspaces sheet. */
async function switchTo(from: string, to: string) {
  await act(async () => sessions.get(from)!.switchTo(rowOf(from, to)));
  await nextFrame();
}

beforeEach(() => {
  mockDrawn.length = 0;
  mockUnder.length = 0;
  sessions.clear();
  mounts = [];
  canvases = [];
  slides = [];
  held = null;
});

it.each([
  ["the canvas", ""],
  ["a Pane screen", "/pane/a1"],
])("opens the Workspace New Tab names from %s in its place, which runs it", async (_from, path) => {
  const { id, client } = fakeClient();
  await open(client, `/workspace/${id}/a${path}`);
  await newTabInB();

  expect(screen).toHavePathname(`/workspace/${id}/b`);
  expect(mounts).toEqual(["a"]);
  expect(client.newTab).toHaveBeenCalledTimes(1);
  expect(client.newTab).toHaveBeenCalledWith(id, expect.objectContaining({ id: "b" }), false);

  // Back leaves for Home, not for the Workspace it took the place of.
  await act(async () => sessions.get("b")!.onBack());
  expect(screen).toHavePathname("/");
});

it("keeps a split under way through a switch away and back, and its refusal for Try Again", async () => {
  const machine = fakeClient();
  await open(machine.client, `/workspace/${machine.id}/a`);
  const split = () => {
    const a = sessions.get("a")!;
    a.split(a.tab!.panes[0], "right");
  };
  await act(async () => split());
  await switchTo("a", "b");
  await switchTo("b", "a");
  expect(mounts).toEqual(["a"]);

  // The Machine has not answered the first split, so a second tap sends nothing.
  await act(async () => split());
  expect(machine.client.newPane).toHaveBeenCalledTimes(1);

  await act(async () => machine.answerSplit({ kind: "failed" }));
  expect(sessions.get("a")!.commands.failure).toMatchObject({ command: "new-pane", side: "right" });
});

it("does not follow a split answered while another Workspace showed, back in its Workspace", async () => {
  const machine = fakeClient();
  machine.publish("connected", [tab("ta", "a1")]);
  await open(machine.client, `/workspace/${machine.id}/a`);
  await act(async () => {
    const a = sessions.get("a")!;
    a.split(a.tab!.panes[0], "right");
  });
  await switchTo("a", "b");
  await act(async () => machine.answerSplit({ kind: "done", pane: "a3" }));
  await act(async () => machine.publish("connected", [tab("ta", "a1", "a3")]));
  await switchTo("b", "a");
  await nextFrame();

  expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
  expect(sessions.get("a")!.only).toBeNull();
});

it("keeps a Tab's saved zoom on Back from Machine Settings to the canvas, under the Machine's state", async () => {
  const machine = fakeClient();
  const tabs = [tab("ta", "a1", "a2"), tab("tz", "z1", "z2")];
  machine.publish("connected", tabs);
  await open(machine.client, `/workspace/${machine.id}/a`);
  await act(async () => views.zoom(machine.id, "a", "tz", "z2"));

  await act(async () => machine.publish("not-connected", tabs));
  await act(async () => sessions.get("a")!.switchTab("tz"));
  await act(async () => sessions.get("a")!.onMachineSettings());
  expect(screen).toHavePathname(`/settings/machines/${machine.id}`);
  await act(async () => router.back());
  expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
  expect(views.get(machine.id, "a").zoom).toEqual({ tz: "z2" });

  await act(async () => machine.publish("connected", tabs));
  await nextFrame();
  expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/z2`);
});

it("keeps the selected Tab's saved zoom as another Tab's Pane screen goes back to the canvas", async () => {
  const machine = fakeClient();
  const tabs = [tab("ta", "a1", "a2"), tab("tz", "z1", "z2")];
  machine.publish("connected", tabs);
  await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
  await act(async () => views.zoom(machine.id, "a", "tz", "z2"));

  await act(async () => machine.publish("not-connected", tabs));
  await act(async () => sessions.get("a")!.switchTab("tz"));
  // The system's own Back, as the edge swipe, takes Tab ta's Pane screen away.
  await act(async () => router.back());
  expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
  expect(views.get(machine.id, "a").zoom).toEqual({ ta: "a1", tz: "z2" });
});

it.each([
  ["the header's Back", () => sessions.get("a")!.onBack()],
  ["Android's Back", () => expect(pressBack()).toBe(true)],
])(
  "leaves for Home on %s from under the Machine's state, keeping the Pane screen's saved zoom",
  async (_input, back) => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
    expect(views.get(machine.id, "a").zoom).toEqual({ ta: "a1" });

    await act(async () => machine.publish("not-connected"));
    await act(async () => back());

    expect(screen).toHavePathname("/");
    expect(views.get(machine.id, "a").zoom).toEqual({ ta: "a1" });
  },
);

it("forgets a zoom whose Tab had one Pane while another Workspace showed", async () => {
  const machine = fakeClient();
  await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
  await switchTo("a", "b");

  await act(async () => machine.publish("connected", [tab("ta", "a1")]));
  await act(async () => machine.publish("connected", [tab("ta", "a1", "a3")]));
  expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
  expect(views.get(machine.id, "a").zoom).toEqual({});

  await switchTo("b", "a");
  expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
});

it("shows the Tab after one that closed while another Workspace showed", async () => {
  const machine = fakeClient();
  const tabs = [tab("t1", "a1"), tab("t2", "a2"), tab("t3", "a3")];
  machine.publish("connected", tabs);
  await open(machine.client, `/workspace/${machine.id}/a`);
  await act(async () => sessions.get("a")!.switchTab("t2"));
  await switchTo("a", "b");

  await act(async () => machine.publish("connected", [tabs[0], tabs[2]]));
  await switchTo("b", "a");
  expect(sessions.get("a")!.tab?.id).toBe("t3");
});

/** The native screen of each Pane route, as the native stack draws it. */
type NativeScreen = {
  type: string;
  props: {
    screenId?: string;
    stackAnimation?: string;
    stackPresentation?: string;
    gestureEnabled?: boolean;
  };
  children: (NativeScreen | string)[] | null;
};
function paneScreens(): NativeScreen[] {
  const found: NativeScreen[] = [];
  const walk = (node: NativeScreen | NativeScreen[] | string | null) => {
    if (node === null || typeof node === "string") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === "RNSScreen" && node.props.screenId?.startsWith("pane/")) found.push(node);
    (node.children ?? []).forEach(walk);
  };
  walk(screen.toJSON() as NativeScreen | NativeScreen[] | null);
  return found;
}

// The Workspace layout's options bring a split's Pane screen in from the side it split to.
it.each([
  ["a Pane screen", "/pane/a1", [tab("ta", "a1", "a2")], "right", "slide_from_right"],
  ["a Pane screen", "/pane/a1", [tab("ta", "a1", "a2")], "down", "slide_from_bottom"],
  ["a Tab of one Pane", "", [tab("ta", "a1")], "right", "slide_from_right"],
  ["a Tab of one Pane", "", [tab("ta", "a1")], "down", "slide_from_bottom"],
] as const)(
  "pushes the new Pane's screen in from %s by Split %s's side",
  async (_from, path, tabs, side, animation) => {
    const machine = fakeClient();
    machine.publish("connected", [...tabs]);
    await open(machine.client, `/workspace/${machine.id}/a${path}`);
    await act(async () => {
      const a = sessions.get("a")!;
      a.split(a.tab!.panes[0], side);
    });
    await act(async () => machine.answerSplit({ kind: "done", pane: "a3" }));
    await act(async () =>
      machine.publish("connected", [tab("ta", ...tabs[0].panes.map(({ id }) => id), "a3")]),
    );

    expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/a3`);
    expect(paneScreens().at(-1)?.props).toMatchObject({
      stackAnimation: animation,
      stackPresentation: "push",
      gestureEnabled: false,
    });
  },
);

// The stack's own swipe back would take a Pane screen away by the animation it came in with, and
// the zoom's own gestures are blocked for a screen whose gestures are off. The swipe from the left
// edge is the Workspace's own: see `EDGE_SWIPE`.
it("keeps the stack's own gestures off every Pane screen, however it came in", async () => {
  const machine = fakeClient();
  await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
  await act(async () => {
    const a = sessions.get("a")!;
    a.split(a.tab!.panes[0], "down");
  });
  await act(async () => machine.answerSplit({ kind: "done", pane: "a3" }));
  await act(async () => machine.publish("connected", [tab("ta", "a1", "a2", "a3")]));
  expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/a3`);

  const screens = paneScreens();
  expect(screens.length).toBeGreaterThan(0);
  for (const each of screens) expect(each.props.gestureEnabled).toBe(false);
});

// Nothing covers that change, so the canvas shown in the screen's place would show before the
// fade, and the Pane again in it.
it("keeps a closed Pane's screen on its way out, never the canvas in its place", async () => {
  const machine = fakeClient();
  await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
  mockDrawn.length = 0;
  await act(async () => machine.publish("connected", [tab("ta", "a2")]));

  expect(mockDrawn.filter((each) => each.startsWith("canvas"))).toEqual([]);
  expect(mockDrawn.at(-1)).toBe("pane a1 under undefined");

  await nextFrame();
  expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
});

it("puts the next Pane's screen in place of a closed Pane's, never the canvas", async () => {
  const machine = fakeClient();
  await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
  await act(async () => machine.publish("connected", [tab("ta", "a1", "a2", "a3")]));
  mockDrawn.length = 0;
  await act(async () => machine.publish("connected", [tab("ta", "a2", "a3")]));

  expect(mockDrawn.filter((each) => each.startsWith("canvas"))).toEqual([]);
  await nextFrame();
  expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/a2`);
});

describe("a Workspace left zoomed into a Pane", () => {
  /** Leaves Workspace `id` of Machine `machine` zoomed into its Tab's second Pane. */
  const leaveZoomed = (machine: string, id: string) =>
    act(async () => {
      views.select(machine, id, `t${id}`);
      views.zoom(machine, id, `t${id}`, `${id}2`);
    });

  it("opens from Home on that Pane's screen, never showing its canvas", async () => {
    const machine = fakeClient();
    await open(machine.client, "/");
    await leaveZoomed(machine.id, "a");

    await act(async () => mockHome.onOpenWorkspace!(machine.id, "a"));

    expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/a2`);
    expect(canvases).toEqual([]);
    expect(views.get(machine.id, "a").zoom).toEqual({ ta: "a2" });

    // Zoom Out goes to the canvas under it.
    await act(async () => sessions.get("a")!.zoomOut());
    await nextFrame();
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
  });

  // Zoom Out then finds the tiles drawn, and the picture of the Pane shrinks into its own.
  it("draws the canvas under that Pane's screen once the screen is all the way in", async () => {
    const machine = fakeClient();
    await open(machine.client, "/");
    await leaveZoomed(machine.id, "a");
    await act(async () => mockHome.onOpenWorkspace!(machine.id, "a"));
    // The system shows the canvas route until it draws the Pane screen pushed over it.
    expect(mockUnder.at(-1)).toBe("pane a2");

    await act(async () => sessions.get("a")!.paneIn("a2"));
    expect(mockUnder.at(-1)).toBe("canvas ta");
    expect(canvases).toEqual([]);
  });

  it("comes in on that Pane's screen from the Workspaces sheet, never showing its canvas", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a`);
    await leaveZoomed(machine.id, "b");
    await switchTo("a", "b");

    expect(screen).toHavePathname(`/workspace/${machine.id}/b/pane/b2`);
    expect(mounts).toEqual(["a"]);
    // The canvas route shows that Pane's screen until the Pane screen covers it.
    expect(mockDrawn.filter((each) => each.startsWith("canvas tb"))).toEqual([]);

    // Zoom Out goes to the canvas under it, and Back from there still leaves for Home.
    await act(async () => sessions.get("b")!.zoomOut());
    await nextFrame();
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    // Back takes the place of Zoom Out, and works at once.
    await act(async () => sessions.get("b")!.onBack());
    expect(screen).toHavePathname("/");
  });
});

describe("a switch from the Workspaces sheet", () => {
  /** Workspace `a` on screen with its Workspaces sheet up. */
  const openSheet = async (machine: ReturnType<typeof fakeClient>) => {
    await open(machine.client, `/workspace/${machine.id}/a`);
    await act(async () => sessions.get("a")!.openWorkspaces());
  };

  it("keeps the header of the Workspace left until the next one starts to slide in", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    const left = headerText(sessions.get("a")!);
    await switchTo("a", "b");
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    expect(headerText(sessions.get("b")!)).toEqual(left);

    await act(async () => slideStarts?.());
    expect(headerText(sessions.get("b")!)).not.toEqual(left);
    expect(headerText(sessions.get("b")!).title).toBe(sessions.get("b")!.view.workspace.name);
  });

  it("shows the next Workspace at once in the same layout, as the sheet goes down", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await switchTo("a", "b");

    expect(sessions.get("b")!.sheet).toBe(false);
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    expect(mounts).toEqual(["a"]);

    // Back leaves for Home, not for the Workspace it took the place of.
    await act(async () => sessions.get("b")!.sheetGone());
    await act(async () => sessions.get("b")!.onBack());
    expect(screen).toHavePathname("/");
  });

  it("takes the sheet away on Android's Back pressed before the sheet's window takes it", async () => {
    const machine = fakeClient();
    await openSheet(machine);

    await act(async () => expect(pressBack()).toBe(true));

    expect(sessions.get("a")!.sheet).toBe(false);
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
    // With the sheet gone, Back leaves the Workspace again.
    await act(async () => sessions.get("a")!.sheetGone());
    await act(async () => void pressBack());
    expect(screen).toHavePathname("/");
  });

  it("takes the sheet away on Android's Back that comes with the tap on Workspaces", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a`);

    // Both are in before the sheet's view hears it is asked for.
    await act(async () => {
      sessions.get("a")!.openWorkspaces();
      expect(pressBack()).toBe(true);
    });

    expect(sessions.get("a")!.sheet).toBe(false);
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
    // The sheet's view never heard of that sheet and reports none gone. The next one opens, and
    // with none asked for Back leaves the Workspace.
    await act(async () => sessions.get("a")!.openWorkspaces());
    expect(sessions.get("a")!.sheet).toBe(true);
    await act(async () => expect(pressBack()).toBe(true));
    await act(async () => sessions.get("a")!.sheetGone());
    await act(async () => void pressBack());
    expect(screen).toHavePathname("/");
  });

  it("keeps the Pane screen on Android's Back that comes with the tap on Workspaces", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);

    await act(async () => {
      sessions.get("a")!.openWorkspaces();
      expect(pressBack()).toBe(true);
    });

    expect(sessions.get("a")!.sheet).toBe(false);
    expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/a1`);
    expect(sessions.get("a")!.zoomed?.id).toBe("a1");
  });

  it("reads the screens of each other Workspace's shown Tab as it opens", async () => {
    const machine = fakeClient();
    await openSheet(machine);

    expect(machine.client.panePreviews).toHaveBeenCalledWith(
      machine.id,
      ["b1", "b2", "c1", "c2"].map((pane) => ({ pane, known: null })),
      // One size for every Pane.
      { columns: expect.any(Number), rows: expect.any(Number) },
    );
  });

  it("shows the next Workspace's canvas in the Pane screen it leaves, never that Pane", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
    await act(async () => sessions.get("a")!.openWorkspaces());
    mockDrawn.length = 0;
    await switchTo("a", "b");

    // The Pane screen stays while the sheet goes down: the system would not take it away before,
    // and would show a picture of it from before it drew the canvas.
    expect(screen).toHavePathname(`/workspace/${machine.id}/b/pane/a1`);
    const switched = mockDrawn.indexOf("canvas tb under undefined");
    expect(switched).toBeGreaterThanOrEqual(0);
    expect(mockDrawn.slice(switched).filter((each) => each.startsWith("pane a1"))).toEqual([]);

    await act(async () => sessions.get("b")!.sheetGone());
    await nextFrame();
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    expect(mockDrawn.slice(switched).filter((each) => each.startsWith("pane a1"))).toEqual([]);
  });

  // The sheet is a window of its own, still on its way down as the Workspace picked comes in: a
  // form opened then would be under it.
  it("opens New Worktree from another Workspace's row over that Workspace, once the sheet has gone", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a`);
    await act(async () => machine.publish("connected", undefined, undefined, true));
    await act(async () => sessions.get("a")!.openWorkspaces());
    await act(async () => sessions.get("a")!.worktreeMenu(rowOf("a", "b"))!.newWorktree.onPress!());
    await nextFrame();
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);

    await act(async () => sessions.get("b")!.sheetGone());
    expect(screen).toHavePathname(`/new-worktree/${machine.id}/b`);
  });

  it("slides the content up for a Workspace listed below, and down for one above", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await switchTo("a", "c");
    await act(async () => sessions.get("c")!.sheetGone());
    await act(async () => sessions.get("c")!.openWorkspaces());
    await switchTo("c", "b");

    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    expect(slides).toEqual(["up", "down"]);
  });

  it("slides by where the Workspace sits in the list it was picked from", async () => {
    const machine = fakeClient();
    // The Group of `a` and `c` lists `c` above `b`.
    machine.publish("connected", undefined, undefined, false, ["a", "c"]);
    await open(machine.client, `/workspace/${machine.id}/b`);
    await act(async () => sessions.get("b")!.openWorkspaces());
    await switchTo("b", "c");
    await act(async () => sessions.get("c")!.sheetGone());

    // Search lists `b` above `c`, as the Machine does, and New Tab in `b`'s menu switches.
    await act(async () => sessions.get("c")!.openWorkspaces());
    await act(async () => sessions.get("c")!.listedAs(sessions.get("c")!.rows));
    await act(async () => sessions.get("c")!.alerts.handlers.onNewTab?.(rowOf("c", "b")));
    await nextFrame();

    expect(slides).toEqual(["down", "down"]);
  });

  it("takes the first Workspace picked, not a second tap as the sheet goes down", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await switchTo("a", "b");
    await switchTo("b", "c");
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);

    // The next time the sheet opens, it takes a switch again.
    await act(async () => sessions.get("b")!.sheetGone());
    await act(async () => sessions.get("b")!.openWorkspaces());
    await switchTo("b", "c");
    expect(screen).toHavePathname(`/workspace/${machine.id}/c`);
  });

  // The content changes only once its picture is taken, so the Workspace picked, or this one, can
  // go in between.
  it("stays on this Workspace when the one picked goes before its picture is taken", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    held = [];
    await newTabInB();
    await act(async () => machine.publish("connected", undefined, ["a", "c"]));
    await act(async () => held!.forEach((apply) => apply()));

    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
    expect(takeAction(`${machine.id}/b`)).toBeNull();
    expect(machine.client.newTab).not.toHaveBeenCalled();
  });

  it("drops a switch whose Workspace goes before its picture is taken", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    held = [];
    await newTabInB();
    await act(async () => machine.publish("connected", undefined, ["b", "c"]));
    expect(screen).toHavePathname("/");
    await act(async () => held!.forEach((apply) => apply()));

    expect(screen).toHavePathname("/");
    expect(takeAction(`${machine.id}/b`)).toBeNull();
    expect(machine.client.newTab).not.toHaveBeenCalled();
  });
});

describe("switching between a Tab of one Pane and a Tab zoomed into a Pane", () => {
  /**
   * Workspace `a` showing its Tab `tn` of one Pane, with its Tabs `ta` and `tm` left zoomed into
   * `a2` and `m2`.
   */
  const setUp = async () => {
    const machine = fakeClient();
    machine.publish("connected", [tab("ta", "a1", "a2"), tab("tn", "n1"), tab("tm", "m1", "m2")]);
    await open(machine.client, `/workspace/${machine.id}/a`);
    await act(async () => views.select(machine.id, "a", "tn"));
    await act(async () => views.zoom(machine.id, "a", "ta", "a2"));
    await act(async () => views.zoom(machine.id, "a", "tm", "m2"));
    mockDrawn.length = 0;
    return machine;
  };
  const select = async (id: string) => {
    await act(async () => sessions.get("a")!.switchTab(id));
    await nextFrame();
  };
  /** What showed on top, each change once. */
  const shown = () => mockDrawn.filter((each, i) => each !== mockDrawn[i - 1]);

  it("shows the zoomed Pane at once, never the canvas's tiles, with its name in the header", async () => {
    const machine = await setUp();
    await select("ta");

    expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/a2`);
    expect(shown()).toEqual(["pane a2 under a2"]);
  });

  it("shows the Tab of one Pane at once on the way back, never the Pane it leaves", async () => {
    const machine = await setUp();
    await select("ta");
    mockDrawn.length = 0;
    await select("tn");

    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
    expect(shown()).toEqual(["canvas tn under undefined"]);
  });

  it("shows the next zoomed Pane at once from another zoomed Pane", async () => {
    const machine = await setUp();
    await select("ta");
    mockDrawn.length = 0;
    await select("tm");

    expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/m2`);
    expect(shown()).toEqual(["pane m2 under m2"]);
  });

  it("slides each Tab in from the side its pill is on", async () => {
    await setUp();
    await select("ta");
    await select("tm");

    expect(slides).toEqual(["right", "left"]);
  });
});

describe("the Workspace New Worktree opened", () => {
  it("takes this one's place once the Machine lists it", async () => {
    const machine = fakeClient();
    machine.publish("connected", undefined, ["a", "b"]);
    await open(machine.client, `/workspace/${machine.id}/a`);

    await act(async () => askSwitch(`${machine.id}/a`, `${machine.id}/c`));
    await nextFrame();
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);

    await act(async () => machine.publish("connected"));
    await nextFrame();
    expect(screen).toHavePathname(`/workspace/${machine.id}/c`);
  });

  it("takes this one's place at once when the Machine listed it before it answered", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a`);

    await act(async () => askSwitch(`${machine.id}/a`, `${machine.id}/c`));
    await nextFrame();

    expect(screen).toHavePathname(`/workspace/${machine.id}/c`);
  });
});
