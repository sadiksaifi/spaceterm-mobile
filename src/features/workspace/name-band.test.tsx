import { afterEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Component, type ReactNode } from "react";
import { Dimensions, ScrollView } from "react-native";

import type { Pane, SplitSide, Tab } from "@/shared/machines/model";

import type { NameBand } from "./canvas";
import { CanvasView, type TileProps } from "./components/canvas-view";
// iOS's, which Jest renders for unless asked.
import { usePaneNameBand } from "./pane-name";

/**
 * The space iOS gives a name at the default text size: the 36-point bar over the snapshot, and the
 * 4-point inset under it, as `SHELL` in `pane-name.ios.ts` sets them.
 */
const LABEL = 40;

// The native module on iOS as the tests set it: the line of a name, iOS Subheadline at the default size
// until a test changes the text size, each change a new revision. A name with a Burmese letter in
// it takes Burmese's taller line. Every measure is kept in `mockMeasured`, and
// `mockBeforeListening` runs once after the next measure, as the system may change the text size
// before anything listens.
const mockSize = { current: 17.9, revision: 0 };
const mockBurmese = 27.3;
const mockTextSize = new Set<() => void>();
const mockMeasured: string[][] = [];
let mockBeforeListening: (() => void) | null = null;
jest.mock("@/modules/text-metrics", () => {
  const lineOf = (text: string) => ({
    height: /[က-႟]/.test(text) ? Math.max(mockSize.current, mockBurmese) : mockSize.current,
  });
  const measure = (texts: readonly string[]) => {
    mockMeasured.push([...texts]);
    const measured = { revision: mockSize.revision, standard: 17.9, lines: texts.map(lineOf) };
    const then = mockBeforeListening;
    mockBeforeListening = null;
    then?.();
    return measured;
  };
  return {
    measureSwiftUI: (_style: string, _weight: string, texts: readonly string[]) => measure(texts),
    textSizeRevision: () => mockSize.revision,
    addTextSizeListener: (listener: () => void) => {
      mockTextSize.add(listener);
      return { remove: () => mockTextSize.delete(listener) };
    },
  };
});
/** The system changes the text size to one whose name line is `current` high, and says so. */
const changeTextSize = (current: number) => {
  mockSize.current = current;
  mockSize.revision += 1;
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
const BURMESE = "./မင်္ဂလာပါ";
/** `tab` with its first Pane named in Burmese. */
const burmese: Tab = {
  ...tab,
  panes: tab.panes.map((each, index) => (index === 0 ? { ...each, name: BURMESE } : each)),
};

const WINDOW = Dimensions.get("window");
const setFontScale = (fontScale: number) =>
  Dimensions.set({ window: { ...WINDOW, fontScale }, screen: { ...WINDOW, fontScale } });

afterEach(async () => {
  mockBeforeListening = null;
  await act(async () => changeTextSize(17.9));
  setFontScale(WINDOW.fontScale);
  mockMeasured.length = 0;
});

type Shown = { tab?: Tab; covered?: string | null };
type BandShown = { tab: string; height: number | null } | null;

/** The canvas laid out on a phone, and the tiles it asked for as of its last render. */
async function renderCanvas(
  first: Shown = {},
  onBand: (canvas: string, shown: BandShown) => void = () => {},
) {
  const tiles = new Map<string, TileProps>();
  const canvas = ({ tab: shown = tab, covered = null }: Shown) => (
    <CanvasView
      tab={shown}
      covered={covered}
      onBand={onBand}
      renderTile={(props) => {
        tiles.set(props.tile.pane.id, props);
        return null;
      }}
      onEmpty={() => {}}
    />
  );
  await render(canvas(first));
  const [scroll] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(scroll, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  const content = () => {
    const [scrolled] = screen.container.queryAll((each) => each.type === "RCTScrollView");
    const style = [scrolled!.props.contentContainerStyle].flat() as { height?: number }[];
    return style.reduce((height, each) => each?.height ?? height, 0);
  };
  const show = (next: Shown) => act(async () => screen.rerender(canvas(next)));
  return { tiles, content, show };
}

const bands = (tiles: Map<string, TileProps>) =>
  [...tiles.values()].map(({ tile, snapshotHeight }) => tile.height - snapshotHeight);

/** The band one platform's hook gives for `tiles`, as of the last render. */
async function renderBand(tiles: readonly { name: string; width: number }[]) {
  const seen: NameBand[] = [];
  const Probe = ({ shown }: { shown: readonly { name: string; width: number }[] }) => {
    seen.push(usePaneNameBand(shown));
    return null;
  };
  await render(<Probe shown={tiles} />);
  return {
    band: () => seen.at(-1)!,
    show: (next: readonly { name: string; width: number }[]) =>
      act(async () => screen.rerender(<Probe shown={next} />)),
  };
}

// The canvas keeps the size it last had for the next one that mounts, so the test of a canvas that
// mounts before it knows its size goes first.
it("tells its Tab as it mounts, the space for the names once laid out, and nothing as it goes", async () => {
  const told: [string, BandShown][] = [];
  const onBand = (canvas: string, shown: BandShown) => void told.push([canvas, shown]);
  await render(
    <CanvasView tab={burmese} renderTile={() => null} onEmpty={() => {}} onBand={onBand} />,
  );
  // Before its first layout the canvas measures no names, and tells only its Tab.
  expect(told).toEqual([[expect.any(String), { tab: "t", height: null }]]);

  const [scroll] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(scroll, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  const [[canvas]] = told;
  expect(told.slice(1)).toEqual([[canvas, { tab: "t", height: LABEL + 10 }]]);

  await act(async () => screen.unmount());
  expect(told.at(-1)).toEqual([canvas, null]);
});

it("gives each tile's name the room it has at the default text size", async () => {
  const { tiles } = await renderCanvas();

  expect(bands(tiles)).toEqual(Array(5).fill(LABEL));
  expect([...tiles.values()].map(({ tile }) => tile.height)).toEqual(Array(5).fill(204 + LABEL));
});

it("makes room on each tile for a name at the largest text size, the snapshots kept", async () => {
  // iOS Subheadline at Accessibility Extra Extra Extra Large.
  await act(async () => changeTextSize(50.12));
  const { tiles } = await renderCanvas();

  expect(bands(tiles)).toEqual(Array(5).fill(LABEL + 33));
  expect(new Set([...tiles.values()].map(({ snapshotHeight }) => snapshotHeight))).toEqual(
    new Set([204]),
  );
});

it("moves the tiles apart as the text size changes while the canvas shows", async () => {
  const { tiles, content } = await renderCanvas();
  const before = content();

  await act(async () => changeTextSize(25.06));

  expect(bands(tiles)).toEqual(Array(5).fill(LABEL + 8));
  expect(tiles.get("b")!.tile.y).toBe(204 + LABEL + 8 + 8);
  expect(content()).toBe(before + 5 * 8);
});

it("measures at the new text size when React Native hears of it before the module", async () => {
  const { tiles } = await renderCanvas();

  // React Native's font scale comes first, while the module still measures the size before.
  await act(async () => setFontScale(1.353));
  expect(bands(tiles)).toEqual(Array(5).fill(LABEL));
  // Then the module hears of the new size.
  await act(async () => changeTextSize(25.06));

  expect(bands(tiles)).toEqual(Array(5).fill(LABEL + 8));
});

it("takes a change of the text size the module told of before anything listened", async () => {
  // The module reads the text size the person chose just after the first measure, and tells of
  // it before the band listens.
  mockBeforeListening = () => {
    mockSize.current = 25.06;
    mockSize.revision += 1;
  };
  const { band } = await renderBand([{ name: "a", width: 370 }]);

  expect(band().height).toBe(LABEL + 8);
});

it("makes room on every tile for the tallest name, one in a taller script among them", async () => {
  const { tiles } = await renderCanvas({ tab: burmese });

  // Burmese's line is 27.3 points at the default size, 9.4 more than San Francisco's.
  expect(bands(tiles)).toEqual(Array(5).fill(LABEL + 10));
});

it("measures only a name that changes, and every name again at a new text size", async () => {
  const { band, show } = await renderBand([
    { name: "a", width: 370 },
    { name: "b", width: 370 },
  ]);
  mockMeasured.length = 0;

  await show([
    { name: "a", width: 370 },
    { name: BURMESE, width: 370 },
  ]);
  expect(mockMeasured).toEqual([[BURMESE]]);
  expect(band().height).toBe(LABEL + 10);

  await act(async () => changeTextSize(25.06));
  expect(mockMeasured.at(-1)).toEqual(["a", BURMESE]);
  expect(band().height).toBe(LABEL + 10);
});

it("keeps the lines of only so many names", async () => {
  const { show } = await renderBand([{ name: "name 0", width: 370 }]);
  for (let index = 1; index < 300; index += 1) await show([{ name: `name ${index}`, width: 370 }]);
  mockMeasured.length = 0;

  // The latest names are kept; the first is long gone and measured again.
  await show([{ name: "name 299", width: 370 }]);
  expect(mockMeasured).toEqual([]);
  await show([{ name: "name 0", width: 370 }]);
  expect(mockMeasured).toEqual([["name 0"]]);
});

it("lets go of the names a band showed once it goes, past so many", async () => {
  const many = Array.from({ length: 300 }, (_, index) => ({ name: `gone ${index}`, width: 370 }));
  await renderBand(many);
  await act(async () => screen.unmount());
  mockMeasured.length = 0;

  // The first names it showed are long gone, and measured again.
  await renderBand([{ name: "gone 0", width: 370 }]);
  expect(mockMeasured).toEqual([["gone 0"]]);
});

it("keeps the names of a band that comes as another goes", async () => {
  const names = (prefix: string) =>
    Array.from({ length: 300 }, (_, index) => ({ name: `${prefix} ${index}`, width: 370 }));
  const [leaving, coming] = [names("leaving"), names("coming")];
  const Band = ({ shown }: { shown: readonly { name: string; width: number }[] }) => {
    usePaneNameBand(shown);
    return null;
  };
  // One canvas goes and another comes in its place in the same commit, as at a Tab's switch.
  const Canvas = ({ which }: { which: "leaving" | "coming" }) =>
    which === "leaving" ? (
      <Band key="leaving" shown={leaving} />
    ) : (
      <Band key="coming" shown={coming} />
    );
  await render(<Canvas which="leaving" />);
  await act(async () => screen.rerender(<Canvas which="coming" />));
  mockMeasured.length = 0;

  await act(async () => screen.rerender(<Canvas which="coming" />));
  expect(mockMeasured).toEqual([]);
});

it("keeps none of the names of a render React drops", async () => {
  class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    render() {
      return this.state.failed ? null : this.props.children;
    }
  }
  const many = Array.from({ length: 300 }, (_, index) => ({
    name: `dropped ${index}`,
    width: 370,
  }));
  const Fails = () => {
    usePaneNameBand(many);
    throw new Error("dropped");
  };
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  await render(
    <Boundary>
      <Fails />
    </Boundary>,
  );
  error.mockRestore();

  // A band that commits drops the dropped render's names past so many.
  const { show } = await renderBand([{ name: "kept", width: 370 }]);
  mockMeasured.length = 0;
  await show([{ name: "dropped 0", width: 370 }]);
  expect(mockMeasured).toEqual([["dropped 0"]]);
});

it("keeps the tile of the Pane on screen in view as the names above it take more room", async () => {
  const scrollTo = jest.spyOn(ScrollView.prototype, "scrollTo");
  // The last of the five Panes' screen covers the canvas.
  const { tiles } = await renderCanvas({ covered: "e" });
  const before = tiles.get("e")!.tile.y;
  scrollTo.mockClear();

  await act(async () => changeTextSize(50.12));

  const after = tiles.get("e")!.tile;
  expect(after.y).toBe(before + 4 * 33);
  // The canvas scrolls at once to show all of the tile at its new place, 874 points high.
  const last = scrollTo.mock.lastCall?.[0] as { y: number; animated?: boolean } | undefined;
  expect(last?.animated).toBe(false);
  expect(last!.y).toBeLessThanOrEqual(after.y);
  expect(last!.y + 874).toBeGreaterThanOrEqual(after.y + after.height);
  scrollTo.mockRestore();
});
