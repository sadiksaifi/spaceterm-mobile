import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Dimensions, useWindowDimensions } from "react-native";

import type { MachineClient, Pane, SplitSide, Tab } from "@/shared/machines/model";

import { CANVAS, canvasLayout } from "./canvas";
import { CanvasView } from "./components/canvas-view";
import { splitOf } from "./layout";
import {
  FRESH_EVERY,
  REQUEST_PANES,
  SHOWN_WAIT,
  usePanePreviews,
  useTilesShown,
} from "./use-pane-previews";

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

// More Panes than one request takes. Each of p1 to p38 is split down from the one before, so most
// are far below the screen, and p39 is split right of p0, so its card is on screen beside p0's.
const panes = [
  pane("p0", null, "right"),
  ...Array.from({ length: 38 }, (_, index) => pane(`p${index + 1}`, `p${index}`, "down")),
  pane("p39", "p0", "right"),
];
const ids = panes.map(({ id }) => id);
const tab: Tab = { id: "t", name: "t", panes };
/** How long the tiles take to move to new places. */
const MOVE = 320;

function Workspace({
  client,
  onShown = () => {},
  sized = true,
}: {
  client: Pick<MachineClient, "panePreviews">;
  onShown?: (panes: ReadonlySet<string>) => void;
  /** Whether the cards' size follows the window's, or stays as it is, as a size rounded can. */
  sized?: boolean;
}) {
  const window = useWindowDimensions();
  const shown = useTilesShown(tab.id, window);
  const size = sized
    ? { columns: Math.round(window.width / 4), rows: Math.round(window.height / 8) }
    : { columns: 112, rows: 104 };
  usePanePreviews(client, "mac", ids, true, size, ids, "", shown.read);
  return (
    <CanvasView
      tab={tab}
      renderTile={() => null}
      onEmpty={() => {}}
      onShown={(panes, measuredIn) => {
        shown.tell(panes, measuredIn);
        onShown(panes);
      }}
    />
  );
}

const WINDOW = Dimensions.get("window");
const resize = (width: number, height: number) =>
  Dimensions.set({ window: { ...WINDOW, width, height }, screen: { ...WINDOW, width, height } });

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  resize(WINDOW.width, WINDOW.height);
});

// The canvas keeps the size it last had for the next one that mounts, so the test of a canvas that
// never hears its size goes first.
it("reads in the Tab's order once a canvas that says nothing has had its wait", async () => {
  const panePreviews = jest.fn<MachineClient["panePreviews"]>();
  panePreviews.mockResolvedValue({});
  await render(<Workspace client={{ panePreviews }} />);
  await act(async () => {
    jest.advanceTimersByTime(SHOWN_WAIT + 100);
  });

  expect(panePreviews).toHaveBeenCalled();
  expect(panePreviews.mock.calls[0]![1].map(({ pane }) => pane)).toEqual(ids);
});

it("waits for the canvas to say which cards are on screen before its first read", async () => {
  expect(ids.length).toBeGreaterThan(REQUEST_PANES);
  const panePreviews = jest.fn<MachineClient["panePreviews"]>();
  panePreviews.mockResolvedValue({});
  await render(<Workspace client={{ panePreviews }} />);
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  expect(panePreviews).not.toHaveBeenCalled();

  // The canvas hears its size later than the read starts, as on a cold open.
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  await act(async () => {
    jest.advanceTimersByTime(100);
  });

  expect(panePreviews).toHaveBeenCalled();
  const first = panePreviews.mock.calls[0]![1].map(({ pane }) => pane);
  expect(first.slice(0, REQUEST_PANES)).toContain("p39");
  expect(first.slice(0, 2)).toEqual(["p0", "p1"]);
  expect(first).toHaveLength(ids.length);
});

it("tells the cards on screen where the canvas is, not where a scroll to a new card goes", async () => {
  const onShown = jest.fn<(panes: ReadonlySet<string>) => void>();
  const canvasOf = (shown: Tab) => (
    <CanvasView tab={shown} renderTile={() => null} onEmpty={() => {}} onShown={onShown} />
  );
  const { rerender } = await render(canvasOf(tab));
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  const atTop = [...onShown.mock.lastCall![0]];
  expect(atTop).toContain("p0");

  // A Pane split down from the last one comes in far below, and the canvas scrolls to it.
  const more = [...panes, pane("p40", "p38", "down")];
  await rerender(canvasOf({ ...tab, panes: more }));
  expect([...onShown.mock.lastCall![0]]).toEqual(atTop);

  // The scroll view says where the scroll took it.
  const arrived = canvasLayout(
    splitOf(more)!,
    { width: 370, height: 842 },
    CANVAS.label,
  ).tiles.find((tile) => tile.pane.id === "p40")!;
  await fireEvent(canvas, "scroll", {
    nativeEvent: { contentOffset: { x: 0, y: arrived.y } },
  });
  expect(onShown.mock.lastCall![0]).toContain("p40");
  expect(onShown.mock.lastCall![0]).not.toContain("p0");
});

it("keeps a card on screen told while the cards move to new places", async () => {
  const onShown = jest.fn<(panes: ReadonlySet<string>) => void>();
  const canvasOf = (shown: Tab) => (
    <CanvasView tab={shown} renderTile={() => null} onEmpty={() => {}} onShown={onShown} />
  );
  const { rerender } = await render(canvasOf(tab));
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  const before = [...onShown.mock.lastCall![0]];

  // A Pane split down from p0 pushes the cards under it down, as they move there over a while.
  await rerender(canvasOf({ ...tab, panes: [...panes, pane("p40", "p0", "down")] }));
  const moving = onShown.mock.lastCall![0];
  for (const each of before) expect(moving).toContain(each);

  await act(async () => {
    jest.advanceTimersByTime(MOVE);
  });
  const moved = onShown.mock.lastCall![0];
  expect(moved).toContain("p40");
  expect(before.filter((each) => !moved.has(each))).not.toEqual([]);
});

it("tells the cards on screen at the canvas's size when the cards end their move", async () => {
  const onShown = jest.fn<(panes: ReadonlySet<string>) => void>();
  const canvasOf = (shown: Tab, told = onShown) => (
    <CanvasView tab={shown} renderTile={() => null} onEmpty={() => {}} onShown={told} />
  );
  const { rerender, unmount } = await render(canvasOf(tab));
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  const more = { ...tab, panes: [...panes, pane("p40", "p0", "down")] };
  await rerender(canvasOf(more));

  // While the cards move, the canvas grows taller, as in split view, and shows more of them. The
  // tiles keep their places: the Panes need more room than either size.
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 1300 } },
  });
  expect(
    canvasLayout(splitOf(more.panes)!, { width: 370, height: 1268 }, CANVAS.label).tiles,
  ).toEqual(canvasLayout(splitOf(more.panes)!, { width: 370, height: 842 }, CANVAS.label).tiles);
  await act(async () => {
    jest.advanceTimersByTime(MOVE);
  });
  const told = [...onShown.mock.lastCall![0]].sort();
  await unmount();

  // The same canvas, laid out at the taller size from the start.
  const settled = jest.fn<(panes: ReadonlySet<string>) => void>();
  await render(canvasOf(more, settled));
  const [again] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(again, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 1300 } },
  });
  expect(told).toEqual([...settled.mock.lastCall![0]].sort());
});

it("waits for the canvas to say which cards are on screen at the window's new size", async () => {
  const panePreviews = jest.fn<MachineClient["panePreviews"]>();
  panePreviews.mockResolvedValue({});
  const onShown = jest.fn<(panes: ReadonlySet<string>) => void>();
  await act(async () => resize(402, 874));
  await render(<Workspace client={{ panePreviews }} onShown={onShown} />);
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  expect(panePreviews).toHaveBeenCalled();
  const before = onShown.mock.lastCall![0];

  // The window grows taller, as in split view, and the reads start over at the new size before
  // the canvas has measured itself again.
  panePreviews.mockClear();
  await act(async () => resize(402, 1300));
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  expect(panePreviews).not.toHaveBeenCalled();

  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 1300 } },
  });
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  const after = onShown.mock.lastCall![0];
  expect([...after].filter((each) => !before.has(each))).not.toEqual([]);
  expect(panePreviews).toHaveBeenCalled();
  expect(panePreviews.mock.calls[0]![1].map(({ pane }) => pane)).toEqual([
    ...ids.filter((id) => after.has(id)),
    ...ids.filter((id) => !after.has(id)),
  ]);
});

it("waits for the cards on screen at the window's new size when the cards' size stays", async () => {
  const panePreviews = jest.fn<MachineClient["panePreviews"]>();
  panePreviews.mockResolvedValue({});
  const onShown = jest.fn<(panes: ReadonlySet<string>) => void>();
  await act(async () => resize(402, 874));
  await render(<Workspace client={{ panePreviews }} onShown={onShown} sized={false} />);
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  expect(panePreviews).toHaveBeenCalledTimes(1);
  const before = onShown.mock.lastCall![0];

  // The window grows, the reads go on at the same size, and the next one is due before the
  // canvas has measured itself again. No Pane has its screen yet, so it is due in FRESH_EVERY.
  await act(async () => resize(402, 1300));
  await act(async () => {
    jest.advanceTimersByTime(FRESH_EVERY + 50);
  });
  expect(panePreviews).toHaveBeenCalledTimes(1);

  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 1300 } },
  });
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  const after = onShown.mock.lastCall![0];
  expect([...after].filter((each) => !before.has(each))).not.toEqual([]);
  expect(panePreviews).toHaveBeenCalledTimes(2);
  expect(panePreviews.mock.calls[1]![1].map(({ pane }) => pane)).toEqual([
    ...ids.filter((id) => after.has(id)),
    ...ids.filter((id) => !after.has(id)),
  ]);
  expect(panePreviews.mock.calls[1]![2]).toEqual({ columns: 112, rows: 104 });
});

it("waits again for the cards on screen when the window changes size after a wait ran out", async () => {
  const panePreviews = jest.fn<MachineClient["panePreviews"]>();
  panePreviews.mockResolvedValue({});
  const onShown = jest.fn<(panes: ReadonlySet<string>) => void>();
  await act(async () => resize(402, 874));
  await render(<Workspace client={{ panePreviews }} onShown={onShown} sized={false} />);
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  const layout = (height: number) =>
    fireEvent(canvas, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 402, height } } });
  await layout(874);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(panePreviews).toHaveBeenCalledTimes(1);

  // On Android the canvas can measure itself before the window says it changed size, so what it
  // says is told at the size before, and the read that waits for it gives up.
  await layout(1000);
  await act(async () => resize(402, 1000));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(FRESH_EVERY + SHOWN_WAIT + 100);
  });
  expect(panePreviews.mock.calls.length).toBeGreaterThan(1);

  // The window grows again, and the next read waits for the canvas at that size.
  const before = panePreviews.mock.calls.length;
  await act(async () => resize(402, 1300));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(FRESH_EVERY + 50);
  });
  expect(panePreviews).toHaveBeenCalledTimes(before);

  await layout(1300);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  const after = onShown.mock.lastCall![0];
  expect(panePreviews).toHaveBeenCalledTimes(before + 1);
  expect(panePreviews.mock.lastCall![1].map(({ pane }) => pane)).toEqual([
    ...ids.filter((id) => after.has(id)),
    ...ids.filter((id) => !after.has(id)),
  ]);
});

it("starts the wait over when the window changes size while a read waits", async () => {
  const panePreviews = jest.fn<MachineClient["panePreviews"]>();
  panePreviews.mockResolvedValue({});
  const onShown = jest.fn<(panes: ReadonlySet<string>) => void>();
  await act(async () => resize(402, 874));
  await render(<Workspace client={{ panePreviews }} onShown={onShown} sized={false} />);
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  const layout = (height: number) =>
    fireEvent(canvas, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 402, height } } });
  await layout(874);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(panePreviews).toHaveBeenCalledTimes(1);

  // The window grows, and the next read, due in FRESH_EVERY, waits most of its wait for the canvas.
  await act(async () => resize(402, 1000));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(FRESH_EVERY + SHOWN_WAIT - 100);
  });
  expect(panePreviews).toHaveBeenCalledTimes(1);

  // It grows again before the canvas has said anything at either size: the read waits on for it.
  await act(async () => resize(402, 1300));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(200);
  });
  expect(panePreviews).toHaveBeenCalledTimes(1);

  await layout(1300);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  const after = onShown.mock.lastCall![0];
  expect(panePreviews).toHaveBeenCalledTimes(2);
  expect(panePreviews.mock.lastCall![1].map(({ pane }) => pane)).toEqual([
    ...ids.filter((id) => after.has(id)),
    ...ids.filter((id) => !after.has(id)),
  ]);
});

it("keeps reading while the window changes size again and again before the canvas says", async () => {
  const panePreviews = jest.fn<MachineClient["panePreviews"]>();
  panePreviews.mockResolvedValue({});
  await act(async () => resize(402, 874));
  await render(<Workspace client={{ panePreviews }} sized={false} />);
  const [canvas] = screen.container.queryAll((each) => each.type === "RCTScrollView");
  await fireEvent(canvas, "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 874 } },
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
  expect(panePreviews).toHaveBeenCalledTimes(1);

  // A divider dragged for a while: the window changes size every 100 ms, the cards' size stays,
  // and the canvas says nothing at any of the sizes.
  for (let step = 1; step <= 30; step += 1) {
    await act(async () => resize(402, 874 + step * 10));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });
  }
  expect(panePreviews.mock.calls.length).toBeGreaterThanOrEqual(3);
});
