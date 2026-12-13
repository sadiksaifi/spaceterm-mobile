import { afterEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Dimensions } from "react-native";

import type { Pane, SplitSide, Tab } from "@/shared/machines/model";

import { CanvasView, type TileProps } from "./components/canvas-view";

// The line of a Pane's name as the system sets it, at the text size the test picks: iOS
// Subheadline at the default size until a test changes it.
const mockLine = { current: 17.9, standard: 17.9 };
jest.mock("@/modules/text-metrics", () => ({
  swiftUILineHeight: () => ({ ...mockLine }),
  composeLineHeight: () => ({ ...mockLine }),
}));
jest.mock("react-native-reanimated", () => {
  const { View: MockView } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    __esModule: true,
    default: { View: MockView },
    FadeOut: { duration: () => ({}) },
    LinearTransition: { duration: () => ({}) },
    LayoutAnimationConfig: ({ children }: { children: ReactNode }) => children,
    withTiming: (to: number) => to,
  };
});
jest.mock("react-native-worklets", () => ({
  scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args),
}));

const pane = (id: string, source: string | null, side: SplitSide): Pane => ({
  id,
  name: id,
  source,
  side,
  running: false,
});

// Five Panes stacked, more than the screen holds, so each tile is at its least height.
const ids = ["a", "b", "c", "d", "e"];
const tab: Tab = {
  id: "t",
  name: "t",
  panes: ids.map((id, index) => pane(id, index === 0 ? null : ids[index - 1]!, "down")),
};

const WINDOW = Dimensions.get("window");
const setFontScale = (fontScale: number) =>
  Dimensions.set({ window: { ...WINDOW, fontScale }, screen: { ...WINDOW, fontScale } });

afterEach(() => {
  Object.assign(mockLine, { current: 17.9, standard: 17.9 });
  setFontScale(WINDOW.fontScale);
});

/** The canvas laid out on a phone, and the tiles it asked for as of its last render. */
async function renderCanvas() {
  const tiles = new Map<string, TileProps>();
  await render(
    <CanvasView
      tab={tab}
      renderTile={(props) => {
        tiles.set(props.tile.pane.id, props);
        return null;
      }}
      onEmpty={() => {}}
    />,
  );
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  const content = () => {
    const [scroll] = screen.container.queryAll((each) => each.type === "RCTScrollView");
    const style = [scroll!.props.contentContainerStyle].flat() as { height?: number }[];
    return style.reduce((height, each) => each?.height ?? height, 0);
  };
  return { tiles, content };
}

const bands = (tiles: Map<string, TileProps>) =>
  [...tiles.values()].map(({ tile, snapshotHeight }) => tile.height - snapshotHeight);

it("leaves the name the 26 points under each tile it had at the default text size", async () => {
  const { tiles } = await renderCanvas();

  expect(bands(tiles)).toEqual([26, 26, 26, 26, 26]);
  expect([...tiles.values()].map(({ tile }) => tile.height)).toEqual([230, 230, 230, 230, 230]);
});

it("makes room under each tile for a name at the largest text size, the snapshots kept", async () => {
  // iOS Subheadline at Accessibility Extra Extra Extra Large.
  Object.assign(mockLine, { current: 50.12 });
  setFontScale(3.571);
  const { tiles } = await renderCanvas();

  expect(bands(tiles)).toEqual([59, 59, 59, 59, 59]);
  expect(new Set([...tiles.values()].map(({ snapshotHeight }) => snapshotHeight))).toEqual(
    new Set([204]),
  );
});

it("moves the tiles apart as the text size changes while the canvas shows", async () => {
  const { tiles, content } = await renderCanvas();
  const before = content();

  Object.assign(mockLine, { current: 25.06 });
  await act(async () => setFontScale(1.353));

  expect(bands(tiles)).toEqual([34, 34, 34, 34, 34]);
  expect(tiles.get("b")!.tile.y).toBe(204 + 34 + 8);
  expect(content()).toBe(before + 5 * (34 - 26));
});
