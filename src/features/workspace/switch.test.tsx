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
// The canvas and the Pane screen draw natively; the routes' part is reporting what shows.
jest.mock("./screen", () => ({ __esModule: true, default: () => null }));
jest.mock("./pane-screen", () => ({ __esModule: true, default: () => null }));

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
 * A Machine with Workspaces `a` and `b`, each with a Tab of two Panes. Each test gets its own
 * Machine, so the commands and grid state the app keeps do not carry over.
 */
let machines = 0;
function fakeClient() {
  const id = `mac-${(machines += 1)}`;
  let snapshot: MachinesSnapshot = { starting: false, machines: [] };
  const listeners = new Set<() => void>();
  const publish = (connection: ConnectionState, tabsOfA = [tab("ta", "a1", "a2")]) => {
    const machine = {
      id,
      name: "MacBook Pro",
      connection,
      workspaces: [workspace("a", tabsOfA), workspace("b", [tab("tb", "b1", "b2")])],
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

function WorkspaceLayout() {
  return (
    <WorkspaceProvider>
      <Probe />
      <Stack screenOptions={{ headerShown: false }} />
    </WorkspaceProvider>
  );
}

function Probe() {
  const session = useWorkspace();
  const saved = useSavedViews();
  useEffect(() => {
    sessions.set(session.workspaceId, session);
    views = saved;
  });
  // The Workspace this layout mounted with: a Workspace replaced in place would keep it.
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

/** The Workspaces sheet's New Tab on Workspace `b`, from Workspace `a`. */
async function newTabInB() {
  await act(async () => sessions.get("a")!.alerts.handlers.onNewTab?.(rowOf("a", "b")));
}

/** Switches from Workspace `from` to `to` in the Workspaces sheet. */
async function switchTo(from: string, to: string) {
  await act(async () => sessions.get(from)!.switchTo(rowOf(from, to)));
}

beforeEach(() => {
  sessions.clear();
  mounts = [];
  canvases = [];
});

it.each([
  ["the canvas", ""],
  ["a Pane screen", "/pane/a1"],
])("opens the Workspace New Tab names from %s in its place, which runs it", async (_from, path) => {
  const { id, client } = fakeClient();
  await open(client, `/workspace/${id}/a${path}`);
  await newTabInB();

  expect(screen).toHavePathname(`/workspace/${id}/b`);
  expect(mounts).toEqual(["a", "b"]);
  expect(client.newTab).toHaveBeenCalledTimes(1);
  expect(client.newTab).toHaveBeenCalledWith(id, expect.objectContaining({ id: "b" }), null, false);

  // Back leaves for Home, not for the Workspace it replaced.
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
  expect(mounts).toEqual(["a", "b", "a"]);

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
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
  });

  it("comes in on that Pane's screen from the Workspaces sheet, never showing its canvas", async () => {
    const machine = fakeClient();
    await open(machine.client, `/workspace/${machine.id}/a`);
    await leaveZoomed(machine.id, "b");
    await switchTo("a", "b");

    expect(screen).toHavePathname(`/workspace/${machine.id}/b/pane/b2`);
    expect(mounts).toEqual(["a", "b"]);
    expect(canvases).toEqual(["a"]);

    // Zoom Out goes to the canvas under it, and Back from there still leaves for Home.
    await act(async () => sessions.get("b")!.zoomOut());
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    await act(async () => sessions.get("b")!.onBack());
    expect(screen).toHavePathname("/");
  });
});

it("switches Workspace once the Workspaces sheet has gone down", async () => {
  const machine = fakeClient();
  await open(machine.client, `/workspace/${machine.id}/a`);
  await act(async () => sessions.get("a")!.openWorkspaces());
  await switchTo("a", "b");

  expect(sessions.get("a")!.sheet).toBe(false);
  expect(screen).toHavePathname(`/workspace/${machine.id}/a`);

  await act(async () => sessions.get("a")!.sheetGone());
  expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
});
