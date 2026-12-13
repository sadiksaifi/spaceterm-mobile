import { afterEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Dimensions, ScrollView } from "react-native";

import type { Pane, SplitSide, Tab } from "@/shared/machines/model";

import { CanvasView, type TileProps } from "./components/canvas-view";

// The line of a Pane's name as the native module measures it, at the text size the test picks:
// iOS Subheadline at the default size until a test changes it. A name with a Burmese letter in it
// takes Burmese's taller line. The module tells of a change of the text size through
// `mockTextSize`.
const mockLine = { current: 17.9, standard: 17.9, above: 0, below: 0 };
const mockBurmese = { current: 27.3 };
const mockTextSize = new Set<() => void>();
jest.mock("@/modules/text-metrics", () => {
  const measure = (names: readonly string[]) => ({
    ...mockLine,
    current: names.some((name) => /[\u1000-\u109f]/.test(name))
      ? Math.max(mockLine.current, mockBurmese.current)
      : mockLine.current,
  });
  return {
    measureSwiftUI: (_style: string, _weight: string, names: readonly string[]) => measure(names),
    measureCompose: (_typography: string, names: readonly string[]) => measure(names),
    addTextSizeListener: (listener: () => void) => {
      mockTextSize.add(listener);
      return { remove: () => mockTextSize.delete(listener) };
    },
  };
});
/** The system changes the text size to one whose name line is `current` high. */
const changeTextSize = (current: number) => {
  mockLine.current = current;
  mockTextSize.forEach((tell) => tell());
};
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

afterEach(async () => {
  await act(async () => changeTextSize(17.9));
  setFontScale(WINDOW.fontScale);
});

/** The canvas laid out on a phone, and the tiles it asked for as of its last render. */
async function renderCanvas(shown: Tab = tab, covered: string | null = null) {
  const tiles = new Map<string, TileProps>();
  await render(
    <CanvasView
      tab={shown}
      covered={covered}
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
  await act(async () => changeTextSize(50.12));
  const { tiles } = await renderCanvas();

  expect(bands(tiles)).toEqual([59, 59, 59, 59, 59]);
  expect(new Set([...tiles.values()].map(({ snapshotHeight }) => snapshotHeight))).toEqual(
    new Set([204]),
  );
});

it("moves the tiles apart as the text size changes while the canvas shows", async () => {
  const { tiles, content } = await renderCanvas();
  const before = content();

  await act(async () => changeTextSize(25.06));

  expect(bands(tiles)).toEqual([34, 34, 34, 34, 34]);
  expect(tiles.get("b")!.tile.y).toBe(204 + 34 + 8);
  expect(content()).toBe(before + 5 * (34 - 26));
});

it("measures at the new text size when React Native hears of it before the module", async () => {
  const { tiles } = await renderCanvas();

  // React Native's font scale comes first, while the module still measures the size before.
  await act(async () => setFontScale(1.353));
  expect(bands(tiles)).toEqual([26, 26, 26, 26, 26]);
  // Then the module hears of the new size.
  await act(async () => changeTextSize(25.06));

  expect(bands(tiles)).toEqual([34, 34, 34, 34, 34]);
});

it("makes room under every tile for the tallest name, one in a taller script among them", async () => {
  const [first, ...rest] = tab.panes;
  const { tiles } = await renderCanvas({
    ...tab,
    panes: [
      { ...first!, name: "./\u1019\u1004\u103a\u1039\u1002\u101c\u102c\u1015\u102b" },
      ...rest,
    ],
  });

  // Burmese's line is 27.3 points at the default size, 9.4 more than San Francisco's.
  expect(bands(tiles)).toEqual([36, 36, 36, 36, 36]);
});

it("keeps the tile of the Pane on screen in view as the names above it take more room", async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
  // The last of the five Panes' screen covers the canvas.
  const { tiles } = await renderCanvas(tab, "e");
  const before = tiles.get("e")!.tile.y;
  scrollTo.mockClear();

  await act(async () => changeTextSize(50.12));

  const after = tiles.get("e")!.tile;
  expect(after.y).toBe(before + 4 * (59 - 26));
  // The canvas scrolls at once to show all of the tile at its new place, 874 points high.
  const last = scrollTo.mock.lastCall?.[0] as { y: number; animated?: boolean } | undefined;
  expect(last?.animated).toBe(false);
  expect(last!.y).toBeLessThanOrEqual(after.y);
  expect(last!.y + 874).toBeGreaterThanOrEqual(after.y + after.height);
  scrollTo.mockRestore();
});
