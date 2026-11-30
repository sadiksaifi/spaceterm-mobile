import { beforeEach, expect, it, jest } from "@jest/globals";
import { Stack } from "expo-router";
import { act, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, useState } from "react";

import { MachinesProvider } from "@/shared/machines/client";
import type {
  MachineClient,
  MachinesSnapshot,
  NewTabResult,
  Pane,
  Tab,
  Workspace,
} from "@/shared/machines/model";

import PaneRoute from "./pane-route";
import CanvasRoute from "./route";
import { SavedViewsProvider } from "./saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "./session";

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

/** One Machine with Workspaces `a` and `b`, each with a Tab of two Panes. */
function fakeClient() {
  const snapshot: MachinesSnapshot = {
    starting: false,
    machines: [
      {
        id: "mac",
        name: "MacBook Pro",
        connection: "connected",
        workspaces: [
          workspace("a", [tab("ta", "a1", "a2")]),
          workspace("b", [tab("tb", "b1", "b2")]),
        ],
      },
    ],
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    newTab: jest.fn(() => new Promise<NewTabResult>(() => {})),
    newPane: jest.fn(() => new Promise(() => {})),
    closeTab: jest.fn(async () => ({ kind: "done" })),
    closePane: jest.fn(async () => ({ kind: "done" })),
    connect: jest.fn(async () => {}),
    panePreviews: jest.fn(async () => ({})),
  } as unknown as MachineClient;
}

/** The session of each Workspace layout as it rendered last, by Workspace. */
const sessions = new Map<string, WorkspaceSession>();
let mounts: string[] = [];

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
  useEffect(() => {
    sessions.set(session.workspaceId, session);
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
      index: () => null,
      "workspace/[machineId]/[workspaceId]/_layout": {
        default: WorkspaceLayout,
        unstable_settings: { anchor: "index" },
      },
      "workspace/[machineId]/[workspaceId]/index": CanvasRoute,
      "workspace/[machineId]/[workspaceId]/pane/[paneId]": PaneRoute,
    },
    { initialUrl: url },
  );
}

/** The Workspaces sheet's New Tab on Workspace `b`, from Workspace `a`. */
async function newTabInB() {
  const a = sessions.get("a")!;
  const b = a.rows.find((row) => row.workspace.id === "b")!;
  await act(async () => a.alerts.handlers.onNewTab?.(b));
}

beforeEach(() => {
  sessions.clear();
  mounts = [];
});

it.each([
  ["the canvas", "/workspace/mac/a"],
  ["a Pane screen", "/workspace/mac/a/pane/a1"],
])("opens the Workspace New Tab names from %s in its place, which runs it", async (_from, url) => {
  const client = fakeClient();
  await open(client, url);
  await newTabInB();

  expect(screen).toHavePathname("/workspace/mac/b");
  expect(mounts).toEqual(["a", "b"]);
  expect(client.newTab).toHaveBeenCalledTimes(1);
  expect(client.newTab).toHaveBeenCalledWith(
    "mac",
    expect.objectContaining({ id: "b" }),
    null,
    false,
  );

  // Back leaves for Home, not for the Workspace it replaced.
  await act(async () => sessions.get("b")!.onBack());
  expect(screen).toHavePathname("/");
});
