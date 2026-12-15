import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { noScreen, type Pane, type Tab } from "@/shared/machines/model";

import type { Opening } from "../../card-growth";
import type { TileProps } from "../canvas-view";
// The Android canvas, which Jest renders for iOS unless asked.
import CanvasScreen from "../../screen.android";
import type { WorkspaceSession } from "../../session";

// Compose's views, as plain views. The card takes a tap by its `combinedClickable`, and Close is a
// button by its label.
jest.mock("@expo/ui/jetpack-compose", () => {
  const { Pressable, Text, View } =
    jest.requireActual<typeof import("react-native")>("react-native");
  const Pass = ({
    children,
    modifiers,
  }: {
    children?: ReactNode;
    modifiers?: { onClick?: () => void }[];
  }) => {
    const clicks = modifiers?.find((each) => each.onClick !== undefined);
    return clicks ? (
      <Pressable testID="card" onPress={clicks.onClick}>
        {children}
      </Pressable>
    ) : (
      <View>{children}</View>
    );
  };
  const Menu = Object.assign(Pass, { Trigger: Pass, Items: Pass });
  const Item = Object.assign(Pass, { Text: Pass });
  return {
    Box: Pass,
    Column: Pass,
    Row: Pass,
    DropdownMenu: Menu,
    DropdownMenuItem: Item,
    IconButton: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <Pressable onPress={onClick}>{children}</Pressable>
    ),
    Icon: ({ contentDescription }: { contentDescription?: string }) => (
      <Text>{contentDescription}</Text>
    ),
    Text,
    useMaterialColors: () => new Proxy({}, { get: () => "#000000" }),
  };
});
jest.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  ...new Proxy({}, { get: () => () => ({}) }),
  __esModule: true,
  alpha: () => ({}),
  background: () => ({}),
  clip: () => ({}),
  combinedClickable: (handlers: { onClick?: () => void }) => handlers,
  defaultMinSize: () => ({}),
  fillMaxSize: () => ({}),
  fillMaxWidth: () => ({}),
  height: () => ({}),
  offset: () => ({}),
  padding: () => ({}),
  semantics: () => ({}),
  Shapes: { RoundedCorner: () => ({}), Rectangle: {} },
  size: () => ({}),
  weight: () => ({}),
}));
jest.mock("@/modules/compose-modifiers", () => ({
  roundedBorder: () => ({}),
  hiddenFromAccessibility: () => ({}),
}));
jest.mock("@/shared/ui/android/screen-host", () => ({
  ScreenHost: ({ children }: { children?: ReactNode }) => children,
}));
jest.mock("@/shared/theme/colors", () => ({
  useColors: () => ({ separator: "#cccccc", groupedRow: "#eeeeee", text: "#111111" }),
}));
jest.mock("../../terminal", () => ({
  usePageCell: () => ({ width: 8, height: 16 }),
  useTerminalColors: () => ({ foreground: "#242424", background: "#ffffff" }),
  useTerminalFontSize: () => 13,
}));
jest.mock("./live-terminal", () => ({ LiveTerminal: () => null }));
jest.mock("./pane-snapshot", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { PaneSnapshot: () => <View testID="snapshot" /> };
});
jest.mock("react-native-reanimated", () => ({ __esModule: true, default: {} }));
jest.mock("react-native-worklets", () => ({}));
// The card's growth, which the iOS canvas's tests drive: here, what the tile asks of it.
const mockGrow = jest.fn<(opening: Opening) => void>();
jest.mock("../../card-growth", () => ({
  OPENED_AT: new Map(),
  placeOf: () => ({ x: 8, y: 72, width: 224, height: 230 }),
  useCardGrowth: () => ({
    stage: { current: null },
    growing: null,
    covers: false,
    grow: mockGrow,
    onGrown: () => {},
  }),
  useZooming: () => null,
}));
// The canvas places one tile of the smallest size, for the ended Pane: a bar of 40 over a
// snapshot of 186, and the shell's inset of 4 under it.
const mockPane = { id: "a", name: "Terminal" } as Pane;
jest.mock("../canvas-view", () => ({
  CanvasView: ({ renderTile }: { renderTile: (props: TileProps) => ReactNode }) =>
    renderTile({
      tile: { pane: mockPane, width: 224, height: 230 },
      snapshotHeight: 186,
      nameHidden: false,
    } as TileProps),
  splitHalf: () => ({ x: 0, y: 0, width: 108, height: 186 }),
}));

const split = jest.fn();
function session(picking: WorkspaceSession["picking"]) {
  return {
    tab: { id: "t", panes: [mockPane] } as unknown as Tab,
    only: null,
    picking,
    screens: { a: noScreen("ended", { kind: "end-all-sessions" }) },
    commands: { closing: () => false, closePane: () => {} },
    canSplit: () => true,
    split,
    pickSplit: () => {},
    tilesShown: () => {},
    paneHref: () => "/",
  } as unknown as WorkspaceSession;
}

beforeEach(() => {
  mockGrow.mockClear();
  split.mockClear();
});

describe("a Pane's tile on Android", () => {
  it("has Close in its bar, and grows the whole card on a tap", async () => {
    await render(<CanvasScreen session={session(null)} />);
    expect(screen.getByText("Close Pane, Terminal")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("card"));
    expect(mockGrow).toHaveBeenCalledTimes(1);
    expect(mockGrow.mock.calls[0]![0]).toMatchObject({
      pane: mockPane,
      card: { x: 8, y: 72, width: 224, height: 230 },
      bar: 40,
      name: "Terminal",
      closable: true,
    });
    expect(split).not.toHaveBeenCalled();
  });

  it("has no Close while a split waits for its Pane, and a tap splits it", async () => {
    await render(<CanvasScreen session={session("right")} />);
    expect(screen.queryByText("Close Pane, Terminal")).toBeNull();

    await fireEvent.press(screen.getByTestId("card"));
    expect(split).toHaveBeenCalledWith(mockPane, "right");
    expect(mockGrow).not.toHaveBeenCalled();
  });
});
