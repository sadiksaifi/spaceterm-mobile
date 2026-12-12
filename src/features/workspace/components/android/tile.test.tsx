import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { noScreen, type Pane, type Tab } from "@/shared/machines/model";

import type { TileProps } from "../canvas-view";
// The Android canvas, which Jest renders for iOS unless asked.
import CanvasScreen from "../../screen.android";
import type { WorkspaceSession } from "../../session";

// Compose's views, as plain views. Close is a button by its label.
jest.mock("@expo/ui/jetpack-compose", () => {
  const { Pressable, Text, View } =
    jest.requireActual<typeof import("react-native")>("react-native");
  const Pass = ({ children }: { children?: ReactNode }) => <View>{children}</View>;
  const Menu = Object.assign(Pass, { Trigger: Pass, Items: Pass });
  const Item = Object.assign(Pass, { Text: Pass });
  return {
    Box: Pass,
    Column: Pass,
    DropdownMenu: Menu,
    DropdownMenuItem: Item,
    FilledTonalIconButton: ({ children }: { children?: ReactNode }) => (
      <Pressable>{children}</Pressable>
    ),
    Icon: ({ contentDescription }: { contentDescription?: string }) => (
      <Text>{contentDescription}</Text>
    ),
    Text,
    useMaterialColors: () => new Proxy({}, { get: () => "#000000" }),
  };
});
jest.mock("@/modules/compose-modifiers", () => ({ roundedBorder: () => ({}) }));
jest.mock("@/shared/ui/android/screen-host", () => ({
  ScreenHost: ({ children }: { children?: ReactNode }) => children,
}));
jest.mock("@/shared/theme/colors", () => ({ useColors: () => ({ separator: "#cccccc" }) }));
jest.mock("../../terminal", () => ({
  usePageCell: () => ({ width: 8, height: 16 }),
  useTerminalColors: () => ({ foreground: "#242424", background: "#ffffff" }),
  useTerminalFontSize: () => 13,
}));
jest.mock("./live-terminal", () => ({ LiveTerminal: () => null }));
// The snapshot, by how far from its top the tile asks its text to keep.
jest.mock("./pane-snapshot", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    PaneSnapshot: ({ clear }: { clear?: number }) => <View testID="snapshot" {...{ clear }} />,
  };
});
// The canvas places one tile of the smallest size, for the ended Pane.
const mockPane = { id: "a", name: "Terminal" } as Pane;
jest.mock("../canvas-view", () => ({
  CanvasView: ({ renderTile }: { renderTile: (props: TileProps) => ReactNode }) =>
    renderTile({
      tile: { pane: mockPane, width: 200, height: 230 },
      snapshotHeight: 204,
      nameHidden: false,
    } as TileProps),
  splitHalf: () => ({ x: 0, y: 0, width: 100, height: 204 }),
}));
jest.mock("expo-router", () => ({
  useNavigation: () => ({ isFocused: () => true, getState: () => ({}) }),
  useRouter: () => ({ push: () => {} }),
}));

function session(picking: WorkspaceSession["picking"]) {
  return {
    tab: { id: "t", panes: [mockPane] } as unknown as Tab,
    only: null,
    picking,
    screens: { a: noScreen("ended", { kind: "end-all-sessions" }) },
    commands: { closing: () => false, closePane: () => {} },
    canSplit: () => true,
    split: () => {},
    pickSplit: () => {},
    tilesShown: () => {},
    paneHref: () => "/",
  } as unknown as WorkspaceSession;
}

describe("an ended Pane's tile on Android", () => {
  it("keeps its state's text clear of Close while Close shows", async () => {
    await render(<CanvasScreen session={session(null)} />);
    expect(screen.getByText("Close Pane, Terminal")).toBeTruthy();
    expect(screen.getByTestId("snapshot").props.clear).toBe(38);
  });

  it("keeps no room for Close while a split waits for its Pane and hides it", async () => {
    await render(<CanvasScreen session={session("right")} />);
    expect(screen.queryByText("Close Pane, Terminal")).toBeNull();
    expect(screen.getByTestId("snapshot").props.clear).toBeUndefined();
  });
});
