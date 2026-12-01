import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Stack } from "expo-router";
import { act, fireEvent, renderRouter, screen } from "expo-router/testing-library";
import { useEffect, type ReactNode } from "react";

import { MachinesProvider } from "@/shared/machines/client";
import type { MachineClient, MachinesSnapshot, NewTabResult, Tab } from "@/shared/machines/model";

import { pruneCommands } from "../../command-store";
import CanvasRoute from "../../route";
import { SavedViewsProvider } from "../../saved-views";
import { useWorkspace, WorkspaceProvider, type WorkspaceSession } from "../../session";
import { text } from "../../text";
import { WorkspacesSheet } from "./workspaces-sheet";

// The store and its expiry timer are module-wide, so a refusal left by one test keeps Jest open.
afterEach(() => pruneCommands({ starting: false, machines: [] }));

jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItem: async () => {} },
}));
// The canvas draws natively.
jest.mock("../../screen", () => ({ __esModule: true, default: () => null }));
jest.mock("../../pane-screen", () => ({ __esModule: true, default: () => null }));

// The sheet's native views, as plain views. The native side's part is noted in order: the sheet's
// slide down ends when the test says, and the full-screen search opens when the test says.
type MockProps = { children?: ReactNode };
const mockNative: string[] = [];
let mockSlid = () => {};
let mockDismiss = () => {};
// Whether the sheet's native view has come up. Before that it has no hide() to call.
let mockUp = true;
let mockOpenSearch = () => {};

jest.mock("@expo/ui/jetpack-compose", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Pressable, Text, View } =
    jest.requireActual<typeof import("react-native")>("react-native");
  const Pass = ({ children }: MockProps) => <View>{children}</View>;
  const Trigger = ({ children }: MockProps) => <View>{children}</View>;
  // A row's tap and its touch and hold.
  const clickable = (modifiers: unknown[] = []) =>
    modifiers.find((each) => (each as { name?: string }).name === "combinedClickable") as
      | { onClick: () => void; onLongClick: () => void }
      | undefined;
  const Item = ({
    onClick,
    enabled = true,
    children,
  }: MockProps & { onClick?: () => void; enabled?: boolean }) => (
    <Pressable onPress={onClick} disabled={!enabled}>
      {children}
    </Pressable>
  );
  return {
    Box: Pass,
    Column: Pass,
    Row: Pass,
    HorizontalDivider: () => null,
    Icon: () => null,
    Text: ({ children }: MockProps) => <Text>{children}</Text>,
    FilledIconButton: Pass,
    DropdownMenu: Object.assign(
      ({ expanded, children }: MockProps & { expanded: boolean }) => (
        <View>
          {React.Children.toArray(children).filter(
            (child) => expanded || (child as { type?: unknown }).type === Trigger,
          )}
        </View>
      ),
      { Trigger, Items: Pass },
    ),
    DropdownMenuItem: Object.assign(Item, { LeadingIcon: Pass, Text: Pass, TrailingIcon: Pass }),
    Surface: ({ modifiers, children }: MockProps & { modifiers?: unknown[] }) => (
      <Pressable
        onPress={clickable(modifiers)?.onClick}
        onLongPress={clickable(modifiers)?.onLongClick}
      >
        {children}
      </Pressable>
    ),
    ModalBottomSheet: function MockSheet({
      ref,
      onDismissRequest,
      children,
    }: MockProps & {
      ref: import("react").Ref<{ hide: () => Promise<void>; expand: () => Promise<void> }>;
      onDismissRequest: () => void;
    }) {
      React.useImperativeHandle(ref, () => ({
        hide: () => {
          mockNative.push("hide");
          if (!mockUp) return Promise.reject(new Error("No handler registered"));
          return new Promise<void>((done) => (mockSlid = done));
        },
        expand: async () => {
          mockNative.push("expand");
        },
      }));
      React.useEffect(() => {
        mockDismiss = onDismissRequest;
      });
      return <View>{children}</View>;
    },
    useMaterialColors: () => new Proxy({}, { get: () => "#000" }),
  };
});
jest.mock("@expo/ui/jetpack-compose/modifiers", () => {
  const modifier = (name: string) => (options?: object) => ({ name, ...options });
  return new Proxy(
    { Shapes: { RoundedCorner: () => ({}) } },
    { get: (target, name: string) => (target as Record<string, unknown>)[name] ?? modifier(name) },
  );
});
jest.mock("@/modules/search-bar", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const Expanded = React.createContext(false);
  function SearchBar({
    ref,
    onExpandedChange,
    children,
  }: MockProps & {
    ref: import("react").Ref<object>;
    onExpandedChange: (expanded: boolean) => void;
  }) {
    const [expanded, setExpanded] = React.useState(false);
    const expand = (to: boolean) => {
      setExpanded(to);
      onExpandedChange(to);
    };
    React.useEffect(() => {
      mockOpenSearch = () => expand(true);
    });
    React.useImperativeHandle(ref, () => ({
      cover: async () => {
        mockNative.push("cover");
        expand(false);
      },
      uncover: async () => mockNative.push("uncover"),
    }));
    return (
      <Expanded value={expanded}>
        <View>{children}</View>
      </Expanded>
    );
  }
  // Results show only while the full-screen search is open.
  SearchBar.Placeholder = () => null;
  SearchBar.Results = function Results({ children }: MockProps) {
    return React.use(Expanded) ? <View>{children}</View> : null;
  };
  return { SearchBar };
});
jest.mock("@/modules/swipe-row", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const Pass = ({ children }: MockProps) => <View>{children}</View>;
  return { SwipeRow: Object.assign(Pass, { Background: () => null, Content: Pass }) };
});

const tab = (id: string): Tab => ({ id, name: id, worktree: null, panes: [] });

/**
 * A Machine with Workspaces `a` and `b`. Each test gets its own Machine, so the commands and grid
 * state the app keeps do not carry over.
 */
let machines = 0;
function fakeClient() {
  const id = `mac-${(machines += 1)}`;
  const machine = {
    id,
    name: "MacBook Pro",
    connection: "connected",
    workspaces: ["a", "b"].map((each) => ({
      id: each,
      name: each,
      directory: `~/${each}`,
      terminalSessions: 1,
      tabs: [tab(`t${each}`)],
      repository: null,
    })),
  };
  const snapshot = {
    starting: false,
    machines: [machine as MachinesSnapshot["machines"][number]],
  };
  const client = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    newTab: jest.fn(() => new Promise<NewTabResult>(() => {})),
    connect: jest.fn(async () => {}),
    panePreviews: jest.fn(async () => ({})),
  } as unknown as MachineClient;
  return { id, client };
}

/** The session of each Workspace layout as it rendered last, by Workspace. */
const sessions = new Map<string, WorkspaceSession>();

function WorkspaceLayout() {
  const session = useWorkspace();
  useEffect(() => {
    sessions.set(session.workspaceId, session);
  });
  return (
    <>
      <WorkspacesSheet open={session.sheet} onClose={session.closeWorkspaces} snackbar={null} />
      <Stack screenOptions={{ headerShown: false }} />
    </>
  );
}

/** Workspace `a` on screen with its Workspaces sheet up. */
async function openSheet({ id, client }: ReturnType<typeof fakeClient>) {
  await renderRouter(
    {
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
        default: () => (
          <WorkspaceProvider>
            <WorkspaceLayout />
          </WorkspaceProvider>
        ),
        unstable_settings: { anchor: "index" },
      },
      "workspace/[machineId]/[workspaceId]/index": CanvasRoute,
    },
    { initialUrl: `/workspace/${id}/a` },
  );
  await act(async () => sessions.get("a")!.openWorkspaces());
}

beforeEach(() => {
  sessions.clear();
  mockNative.length = 0;
  mockUp = true;
});

describe("a switch from the Workspaces sheet", () => {
  it("runs New Tab on another Workspace once, at once, as the sheet slides down over it", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await fireEvent(screen.getByText("b"), "longPress");
    await fireEvent.press(screen.getByText(text.newTab));

    expect(mockNative).toEqual(["hide"]);
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    expect(machine.client.newTab).toHaveBeenCalledTimes(1);
    expect(machine.client.newTab).toHaveBeenCalledWith(
      machine.id,
      expect.objectContaining({ id: "b" }),
      null,
      false,
    );

    // The sheet is the same one, which finishes its slide down.
    await act(async () => mockSlid());
    expect(mockNative).toEqual(["hide"]);
    expect(machine.client.newTab).toHaveBeenCalledTimes(1);
  });

  it("closes the full-screen search before the sheet slides down", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await act(async () => mockOpenSearch());
    // The search's results list the Workspaces after the sheet's own list.
    await fireEvent.press(screen.getAllByText("b").at(-1)!);

    expect(mockNative).toEqual(["cover", "uncover", "hide"]);
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
  });
});

it("leaves when it is closed before its native view has come up, with no slide to wait for", async () => {
  const machine = fakeClient();
  await openSheet(machine);
  expect(screen.getByText("b")).toBeTruthy();
  mockUp = false;

  await act(async () => sessions.get("a")!.closeWorkspaces());

  expect(mockNative).toEqual(["hide"]);
  expect(screen.queryByText("b")).toBeNull();
  // Asked for again, it is a new sheet.
  await act(async () => sessions.get("a")!.openWorkspaces());
  expect(screen.getByText("b")).toBeTruthy();
});

describe("a sheet asked for again before it has left", () => {
  it("comes back up on its way down, and takes a switch of its own", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await fireEvent.press(screen.getByText("b"));
    expect(mockNative).toEqual(["hide"]);

    await act(async () => sessions.get("b")!.openWorkspaces());
    expect(mockNative).toEqual(["hide", "expand"]);
    // The slide down it turned around ends, and the sheet stays.
    await act(async () => mockSlid());
    expect(sessions.get("b")!.sheet).toBe(true);

    await fireEvent.press(screen.getByText("a"));
    expect(mockNative).toEqual(["hide", "expand", "hide"]);
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
    await act(async () => mockSlid());
    expect(screen.queryByText("b")).toBeNull();
  });

  it("comes back up once the person has taken it down, asked for before its close renders", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await act(async () => {
      mockDismiss();
      sessions.get("a")!.openWorkspaces();
    });

    expect(mockNative).toEqual(["expand"]);
    expect(sessions.get("a")!.sheet).toBe(true);
    // It closes as any sheet does, and is gone.
    await act(async () => mockDismiss());
    expect(mockNative).toEqual(["expand", "hide"]);
    await act(async () => mockSlid());
    expect(screen.queryByText("b")).toBeNull();
  });
});
