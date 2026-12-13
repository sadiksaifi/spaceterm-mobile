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
jest.mock("expo-sqlite/kv-store", () => ({
  __esModule: true,
  default: { getItemSync: () => null, setItem: async () => {} },
}));
// The Workspace reads its Panes' screens at the terminal's font size.
jest.mock("../../terminal", () => ({ useTerminalFontSize: () => 13 }));
// The canvas draws natively.
jest.mock("../../screen", () => ({ __esModule: true, default: () => null }));
jest.mock("../../pane-screen", () => ({ __esModule: true, default: () => null }));

// The sheet's native views, as plain views. The native side's part is noted in order: where the
// sheet is told to go each time it is told, its slide down ending when the test says, and the
// full-screen search opening when the test says.
type MockProps = { children?: ReactNode };
const mockNative: string[] = [];
/** Ends the slide down of the close the sheet was told of last. */
let mockSlid = () => {};
let mockHidden = (_asked: number) => {};
let mockDismiss = () => {};
let mockOpenSearch = () => {};

jest.mock("@expo/ui/jetpack-compose", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { Pressable, Text, View } =
    jest.requireActual<typeof import("react-native")>("react-native");
  const Pass = ({ children }: MockProps) => <View>{children}</View>;
  const Trigger = ({ children }: MockProps) => <View>{children}</View>;
  // A row's tap and its touch and hold, or a Group row's tap.
  const clickable = (modifiers: unknown[] = []) =>
    modifiers.find((each) =>
      ["combinedClickable", "clickable"].includes((each as { name?: string }).name ?? ""),
    ) as { onClick: () => void; onLongClick?: () => void } | undefined;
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
      open,
      asked,
      onHidden,
      onDismissRequest,
      children,
    }: MockProps & {
      open: boolean;
      asked: number;
      onHidden: (asked: number) => void;
      onDismissRequest: () => void;
    }) {
      React.useEffect(() => {
        mockNative.push(open ? "up" : "down");
        if (!open) mockSlid = () => mockHidden(asked);
      }, [open, asked]);
      React.useEffect(() => {
        mockDismiss = onDismissRequest;
        mockHidden = onHidden;
      });
      return <View>{children}</View>;
    },
    useMaterialColors: () => new Proxy({}, { get: () => "#000" }),
  };
});
jest.mock("@expo/ui/jetpack-compose/modifiers", () => {
  const modifier = (name: string) => (options?: object) =>
    typeof options === "function" ? { name, onClick: options } : { name, ...options };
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

const tab = (id: string): Tab => ({ id, name: id, panes: [] });

/**
 * A Machine with Workspaces `a` and `b`, the `grouped` ones in one Group. Each test gets its own
 * Machine, so the commands and grid state the app keeps do not carry over.
 */
let machines = 0;
function fakeClient({ grouped = [] as readonly string[] } = {}) {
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
      worktree: null,
      group: grouped.includes(each) ? { id: "g", name: "Group", namedAt: 1 } : null,
      missing: null,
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

/** Workspace `a` on screen. */
async function openWorkspace({ id, client }: ReturnType<typeof fakeClient>) {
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
}

/** Workspace `a` on screen with its Workspaces sheet up. */
async function openSheet(machine: ReturnType<typeof fakeClient>) {
  await openWorkspace(machine);
  await act(async () => sessions.get("a")!.openWorkspaces());
}

beforeEach(() => {
  sessions.clear();
  mockNative.length = 0;
});
afterEach(() => {
  jest.useRealTimers();
});

describe("a switch from the Workspaces sheet", () => {
  it("runs New Tab on another Workspace once, at once, as the sheet slides down over it", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await fireEvent(screen.getByText("b"), "longPress");
    await fireEvent.press(screen.getByText(text.newTab));

    expect(mockNative).toEqual(["up", "down"]);
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    expect(machine.client.newTab).toHaveBeenCalledTimes(1);
    expect(machine.client.newTab).toHaveBeenCalledWith(
      machine.id,
      expect.objectContaining({ id: "b" }),
      false,
    );

    // The sheet is the same one, which finishes its slide down.
    await act(async () => mockSlid());
    expect(mockNative).toEqual(["up", "down"]);
    expect(machine.client.newTab).toHaveBeenCalledTimes(1);
  });

  it("closes the full-screen search before the sheet slides down", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await act(async () => mockOpenSearch());
    // The search's results list the Workspaces after the sheet's own list.
    await fireEvent.press(screen.getAllByText("b").at(-1)!);

    expect(mockNative).toEqual(["up", "cover", "uncover", "down"]);
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
  });
});

describe("a sheet kept while it is closed", () => {
  it("is put together closed a moment after its Workspace, and comes up when asked for", async () => {
    jest.useFakeTimers();
    const machine = fakeClient();
    await openWorkspace(machine);
    expect(mockNative).toEqual([]);
    expect(screen.queryByText("b")).toBeNull();

    await act(async () => jest.advanceTimersByTime(1200));
    expect(mockNative).toEqual(["down"]);
    expect(screen.getByText("b")).toBeTruthy();

    await act(async () => sessions.get("a")!.openWorkspaces());
    expect(mockNative).toEqual(["down", "up"]);
  });

  it("stays as it was once it is down, and starts over a moment later", async () => {
    jest.useFakeTimers();
    const machine = fakeClient();
    await openSheet(machine);
    await fireEvent(screen.getByText("b"), "longPress");
    expect(screen.getByText(text.newTab)).toBeTruthy();

    await act(async () => sessions.get("a")!.closeWorkspaces());
    await act(async () => mockSlid());
    expect(mockNative).toEqual(["up", "down"]);
    expect(sessions.get("a")!.sheet).toBe(false);
    // The row's menu is still open in the sheet put away.
    expect(screen.getByText(text.newTab)).toBeTruthy();

    await act(async () => jest.advanceTimersByTime(800));
    expect(screen.getByText("b")).toBeTruthy();
    expect(screen.queryByText(text.newTab)).toBeNull();
    // Starting over tells the native sheet nothing.
    expect(mockNative).toEqual(["up", "down"]);
  });

  it("starts over only once it has left the screen, however long its slide takes", async () => {
    jest.useFakeTimers();
    const machine = fakeClient();
    await openSheet(machine);
    await fireEvent(screen.getByText("b"), "longPress");

    await act(async () => sessions.get("a")!.closeWorkspaces());
    // Still sliding out, well past the moment a sheet that has left waits.
    await act(async () => jest.advanceTimersByTime(3000));
    expect(screen.getByText(text.newTab)).toBeTruthy();

    await act(async () => mockSlid());
    await act(async () => jest.advanceTimersByTime(799));
    expect(screen.getByText(text.newTab)).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.queryByText(text.newTab)).toBeNull();
  });
});

describe("a sheet asked for again before it has left", () => {
  it("comes back up on its way down, and takes a switch of its own", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await fireEvent.press(screen.getByText("b"));
    expect(mockNative).toEqual(["up", "down"]);
    const slidFirst = mockSlid;

    await act(async () => sessions.get("b")!.openWorkspaces());
    expect(mockNative).toEqual(["up", "down", "up"]);
    // The slide down it turned around is reported late, and the sheet stays.
    await act(async () => slidFirst());
    expect(sessions.get("b")!.sheet).toBe(true);

    await fireEvent.press(screen.getByText("a"));
    expect(mockNative).toEqual(["up", "down", "up", "down"]);
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);
    // The report of the first slide down is not this one's: the sheet is still on its way down,
    // and takes no second switch.
    await act(async () => slidFirst());
    await fireEvent.press(screen.getByText("b"));
    expect(screen).toHavePathname(`/workspace/${machine.id}/a`);

    await act(async () => mockSlid());
    expect(sessions.get("a")!.sheet).toBe(false);
  });

  it("comes back up once the person has taken it down, asked for before its close renders", async () => {
    const machine = fakeClient();
    await openSheet(machine);
    await act(async () => {
      mockDismiss();
      sessions.get("a")!.openWorkspaces();
    });

    // Told again, though it was never told to go down.
    expect(mockNative).toEqual(["up", "up"]);
    expect(sessions.get("a")!.sheet).toBe(true);
    // It closes as any sheet does.
    await act(async () => mockDismiss());
    expect(mockNative).toEqual(["up", "up", "down"]);
    await act(async () => mockSlid());
    expect(sessions.get("a")!.sheet).toBe(false);
  });
});

describe("a Group in the sheet", () => {
  it("opens again with the one on screen's Group open, however soon the sheet comes back", async () => {
    jest.useFakeTimers();
    const machine = fakeClient({ grouped: ["a", "b"] });
    await openSheet(machine);
    expect(screen.getByText("b")).toBeTruthy();

    await fireEvent.press(screen.getByText("Group"));
    expect(screen.queryByText("b")).toBeNull();

    await act(async () => sessions.get("a")!.closeWorkspaces());
    // It slides down as it was.
    expect(screen.queryByText("b")).toBeNull();
    await act(async () => mockSlid());
    // Before the sheet put away starts over.
    await act(async () => jest.advanceTimersByTime(100));
    await act(async () => sessions.get("a")!.openWorkspaces());
    expect(screen.getByText("b")).toBeTruthy();
  });

  it("keeps the Group it opened with open as it slides down for a switch out of it", async () => {
    jest.useFakeTimers();
    const machine = fakeClient({ grouped: ["a"] });
    await openSheet(machine);
    // Collapsed on this device, and open only for the Workspace on screen.
    await fireEvent.press(screen.getByText("Group"));
    await act(async () => sessions.get("a")!.closeWorkspaces());
    await act(async () => mockSlid());
    await act(async () => jest.advanceTimersByTime(800));
    await act(async () => sessions.get("a")!.openWorkspaces());
    expect(screen.getAllByText("a").length).toBeGreaterThan(0);

    await fireEvent.press(screen.getByText("b"));
    expect(screen).toHavePathname(`/workspace/${machine.id}/b`);
    expect(screen.getAllByText("a").length).toBeGreaterThan(0);
  });
});
