import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { router, Stack, useIsFocused } from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useState } from "react";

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
import { SlideContext, type ContentSlide } from "./content-slide";
import { restoredPane, workspaceHref } from "./entry";
import PaneRoute from "./pane-route";
import CanvasRoute from "./route";
import type { SavedViews } from "./saved-view-store";
import { SavedViewsProvider, useSavedViews } from "./saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "./session";

// The store and its expiry timer are module-wide, so a refusal left by one test keeps Jest open.
afterEach(() => pruneCommands({ starting: false, machines: [] }));

// Android's Back button and gesture, which reach the listeners last added first.
const mockBack: (() => boolean | null | undefined)[] = [];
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
jest.mock("./screen", () => {
  const { useIsFocused } = jest.requireActual<typeof import("expo-router")>("expo-router");
  return {
    __esModule: true,
    default: function MockCanvas({ session }: { session: WorkspaceSession }) {
      if (useIsFocused()) mockDrawn.push(`canvas ${session.tab?.id} under ${session.zoomed?.id}`);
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
      return null;
    },
  };
});

function pane(id: string): Pane {
  return { id, name: id, source: null, side: "right", running: false, controlledElsewhere: false };
}

function workspace(id: string, tabs: Tab[]): Workspace {
  return { id, name: id, directory: `~/${id}`, terminalSessions: 1, tabs, repository: null };
}

const tab = (id: string, ...panes: string[]): Tab => ({
  id,
  name: id,
  worktree: null,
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
  ) => {
    const all = [
      workspace("a", tabsOfA),
      workspace("b", [tab("tb", "b1", "b2")]),
      workspace("c", [tab("tc", "c1", "c2")]),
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

/** Home, which reads the saved views as the app's Home does. */
function Home() {
  const saved = useSavedViews();
  useEffect(() => {
    views = saved;
  });
  return null;
}

/** The way each Workspace switch slid the content, with no slide drawn. */
let slides: (string | null)[] = [];
const slide: ContentSlide = {
  move: (direction, apply) => {
    slides.push(direction);
    apply();
  },
  zoomOut: (_pane, _fit, apply) => apply(false),
};

function WorkspaceLayout() {
  return (
    <SlideContext value={{ slide, stage: null, tiles: null }}>
      <WorkspaceProvider>
        <Probe />
        <Stack screenOptions={{ headerShown: false }} />
      </WorkspaceProvider>
    </SlideContext>
  );
}

function Probe() {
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
        unstable_settings: { anchor: "index" },
      },
      "workspace/[machineId]/[workspaceId]/index": RecordedCanvas,
      "workspace/[machineId]/[workspaceId]/pane/[paneId]": PaneRoute,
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
  sessions.clear();
  mounts = [];
  canvases = [];
  slides = [];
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
  expect(client.newTab).toHaveBeenCalledWith(id, expect.objectContaining({ id: "b" }), null, false);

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

    const pane = restoredPane(
      machine.client.getSnapshot(),
      machine.id,
      "a",
      views.get(machine.id, "a"),
    );
    await act(async () =>
      router.navigate(workspaceHref(machine.id, "a", { pane }), { withAnchor: true }),
    );

    expect(screen).toHavePathname(`/workspace/${machine.id}/a/pane/a2`);
    expect(canvases).toEqual([]);
    expect(views.get(machine.id, "a").zoom).toEqual({ ta: "a2" });

    // Zoom Out goes to the canvas under it.
    await act(async () => sessions.get("a")!.zoomOut());
    await nextFrame();
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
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

  it("reads the screens of each other Workspace's shown Tab as it opens", async () => {
    const machine = fakeClient();
    await openSheet(machine);

    expect(machine.client.panePreviews).toHaveBeenCalledWith(machine.id, ["b1", "b2", "c1", "c2"]);
  });

  it("shows the next Workspace's canvas over the Pane screen it leaves, never that Pane", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a/pane/a1`);
    await act(async () => sessions.get("a")!.openWorkspaces());
    mockDrawn.length = 0;
    await switchTo("a", "b");

    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    const switched = mockDrawn.indexOf("canvas tb under undefined");
    expect(switched).toBeGreaterThanOrEqual(0);
    expect(mockDrawn.slice(switched).filter((each) => each.startsWith("pane a1"))).toEqual([]);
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

  it("stays on this Workspace when the one picked is no longer listed", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    const picked = rowOf("a", "b");
    await act(async () => machine.publish("connected", undefined, ["a", "c"]));
    await act(async () => sessions.get("a")!.switchTo(picked));

    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
  });

  it("drops a switch asked after this Workspace has gone", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    const late = sessions.get("a")!;
    const picked = rowOf("a", "b");
    await act(async () => machine.publish("connected", undefined, ["b", "c"]));
    expect(screen).toHavePathname("/");

    await act(async () => late.switchTo(picked));
    expect(screen).toHavePathname("/");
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
    await act(async () => {
      const session = sessions.get("a")!;
      session.selectTab(session.commands.grid.tabs.find((each) => each.id === id)!);
    });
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
});
