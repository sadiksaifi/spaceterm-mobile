import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { useEffect, type ReactNode, type Ref } from "react";
import { View } from "react-native";

import type { StillSourceRef } from "@/modules/still";

import {
  useCanvasShown,
  useContentSlide,
  useSliding,
  type ContentSlide,
  type Swipe,
  type SwipedScreen,
} from "./content-slide";
import { ContentSlideProvider, SlideStage } from "./slide-stage";

// The native side's part, in order: a picture shows, the content changes, the picture goes. Each
// native call settles when the test says, as the main thread runs it. `mockLayers` has the layer
// each picture was taken into.
const mockNative: string[] = [];
const mockLayers: number[] = [];
const mockPending: (() => void)[] = [];
let mockEnd: (finished: boolean) => void = () => {};
/** How many motions the stage has started. */
let mockMotions = 0;
/** Whether the next picture cannot be taken, as when the system copies only part of the views. */
let mockFails = false;
/** How each slide started: from rest, or at speed. */
const mockCurves: string[] = [];

jest.mock("@/modules/still", () => {
  const { useImperativeHandle } = jest.requireActual<typeof import("react")>("react");
  const { View: MockView } = jest.requireActual<typeof import("react-native")>("react-native");
  const call = (name: string) => () =>
    new Promise<void>((done) =>
      mockPending.push(() => {
        mockNative.push(name);
        done();
      }),
    );
  return {
    StillSource: function MockSource({
      ref,
      children,
      onLayout,
    }: {
      ref: Ref<StillSourceRef>;
      children: ReactNode;
      onLayout: (event: object) => void;
    }) {
      useImperativeHandle(ref, () => ({
        take: (layer: number) => {
          if (mockFails) return Promise.reject(new Error("not taken"));
          mockLayers.push(layer);
          return call("take")();
        },
        clear: call("clear"),
      }));
      return (
        <MockView onLayout={onLayout} testID="stage">
          {children}
        </MockView>
      );
    },
    StillLayer: ({ children }: { children: ReactNode }) => <MockView>{children}</MockView>,
    StillPicture: () => null,
  };
});
// What the stage uses of Reanimated, with values held in place. The slide ends when the test says.
jest.mock("react-native-reanimated", () => {
  const { useRef } = jest.requireActual<typeof import("react")>("react");
  const { View: MockView } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    __esModule: true,
    default: { View: MockView },
    Easing: {
      inOut: () => "from rest",
      out: () => "to rest",
      cubic: () => 0,
      bezier: () => "at speed",
    },
    cancelAnimation: () => {},
    useSharedValue: (value: unknown) => useRef({ value }).current,
    useAnimatedStyle: () => ({}),
    withTiming: (to: number, config: { easing?: string }, done: (finished: boolean) => void) => {
      mockEnd = done;
      mockMotions += 1;
      if (config.easing !== undefined) mockCurves.push(config.easing);
      return to;
    },
    withSpring: (to: number, _config: unknown, done: (finished: boolean) => void) => {
      mockEnd = done;
      mockMotions += 1;
      return to;
    },
  };
});
jest.mock("react-native-worklets", () => ({
  scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args),
  scheduleOnUI: (run: () => void) => run(),
}));

/** Runs the native calls asked so far, in order. */
const runNative = () =>
  act(async () => {
    while (mockPending.length > 0) mockPending.shift()!();
    // What the app does once the calls settle.
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
/** The two frames the slide waits for. */
const frames = () => act(async () => jest.advanceTimersByTime(100));

/** The slide as the app last rendered it, whether the content was sliding, and the canvas's say. */
const shown: { slide: ContentSlide | null; sliding: boolean; canvasShown: () => void } = {
  slide: null,
  sliding: false,
  canvasShown: () => {},
};

function Probe() {
  const slide = useContentSlide();
  const sliding = useSliding();
  const canvasShown = useCanvasShown();
  useEffect(() => {
    shown.slide = slide;
    shown.sliding = sliding;
    shown.canvasShown = canvasShown;
  });
  return null;
}
/** The canvas's screen comes back on top, as the Pane screen has gone. */
const canvasShows = () => act(async () => shown.canvasShown());
const move = (...args: Parameters<ContentSlide["move"]>) => shown.slide!.move(...args);

async function renderStage(under?: string) {
  const view = await render(
    <ContentSlideProvider>
      <Probe />
      <SlideStage under={under}>
        <View />
      </SlideStage>
    </ContentSlideProvider>,
  );
  await act(async () => {
    view.getByTestId("stage").props.onLayout({
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
    });
  });
  return view;
}

beforeEach(() => {
  jest.useFakeTimers();
  mockNative.length = 0;
  mockLayers.length = 0;
  mockPending.length = 0;
  mockMotions = 0;
  mockFails = false;
  mockCurves.length = 0;
});

describe("a slide", () => {
  it("shows the picture before the content changes, and takes it away once the slide ends", async () => {
    await renderStage();
    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    expect(mockNative).toEqual(["take", "apply"]);
    expect(shown.sliding).toBe(true);

    await frames();
    await act(async () => mockEnd(true));
    // The slide ends only once the picture has gone.
    expect(shown.sliding).toBe(true);
    await runNative();
    expect(mockNative).toEqual(["take", "apply", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("takes the picture of a move asked during a slide once that slide has ended", async () => {
    await renderStage();
    await act(async () => move("left", () => {}));
    await runNative();
    await frames();

    // No picture is taken, and no content changes, under a motion.
    await act(async () => move("right", () => void mockNative.push("apply")));
    await runNative();
    expect(mockNative).toEqual(["take"]);

    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "apply"]);
    expect(shown.sliding).toBe(true);
  });

  it("takes touch again as a slide ends, though a move asked during it changed nothing", async () => {
    await renderStage();
    await act(async () => move("left", () => {}));
    await runNative();
    await frames();

    // The Workspace picked has gone by the time its picture is taken, so nothing changes.
    await act(async () => move("right", () => false));
    await runNative();
    expect(shown.sliding).toBe(true);

    await act(async () => mockEnd(true));
    await runNative();
    await runNative();
    expect(shown.sliding).toBe(false);
  });

  it("leaves a move unapplied whose picture comes after a later move changed the content", async () => {
    await renderStage();
    await act(async () => move("left", () => void mockNative.push("apply")));
    // A change with no slide comes before the first move's picture is taken.
    await act(async () => move(null, () => void mockNative.push("reselect")));
    await runNative();
    await runNative();
    expect(mockNative).toEqual(["reselect", "take", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  // A tap back on the selected Tab's pill, before the switch away from it has its picture.
  it("leaves a move unapplied once the content is kept as it is, and takes its picture away", async () => {
    await renderStage();
    await act(async () => move("left", () => void mockNative.push("apply")));
    await act(async () => shown.slide!.keep());
    await runNative();
    await runNative();
    expect(mockNative).toEqual(["take", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("lets a slide under way go on as the content is kept", async () => {
    await renderStage();
    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    await frames();
    await act(async () => shown.slide!.keep());
    await runNative();
    expect(mockNative).toEqual(["take", "apply"]);
    expect(shown.sliding).toBe(true);

    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "apply", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("slides a move whose picture comes first once a later move changes nothing", async () => {
    await renderStage();
    await act(async () => move("left", () => void mockNative.push("apply")));
    // The Workspace picked next has gone by the time its picture is taken.
    await act(async () => move("down", () => false));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "apply"]);
    expect(shown.sliding).toBe(true);

    await frames();
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "apply", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("leaves a move unapplied whose picture comes first once a later move slides", async () => {
    await renderStage();
    await act(async () => move("left", () => void mockNative.push("first")));
    await act(async () => move("right", () => void mockNative.push("second")));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "second"]);
    expect(shown.sliding).toBe(true);

    await frames();
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "second", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("takes each next picture into the layer the slide before it did not move", async () => {
    await renderStage();
    await act(async () => move("left", () => {}));
    await runNative();
    await frames();
    // Each move is asked while the slide before it is under way, and waits for its end.
    await act(async () => move("right", () => {}));
    await act(async () => mockEnd(true));
    await runNative();
    await frames();
    await act(async () => move("left", () => {}));
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockLayers).toEqual([0, 1, 0]);
    expect(mockNative).toEqual(["take", "take", "take"]);
    expect(mockCurves).toEqual(["from rest", "from rest"]);
  });

  it("changes the content with nothing over it when the picture cannot be taken", async () => {
    await renderStage();
    mockFails = true;
    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    await runNative();
    expect(mockNative).toEqual(["apply", "clear"]);
    expect(mockMotions).toBe(0);
    expect(shown.sliding).toBe(false);
  });

  it("ends the slide under way, and takes touch, as the content changes with no slide", async () => {
    await renderStage();
    await act(async () => move("left", () => {}));
    await runNative();
    await frames();
    expect(shown.sliding).toBe(true);

    // The content changes with nothing over it: the slide's picture shows what has gone.
    await act(async () => move(null, () => void mockNative.push("apply")));
    await runNative();
    await runNative();
    expect(mockNative).toEqual(["take", "apply", "clear", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("changes the content with nothing over it when a waiting move's picture cannot be taken", async () => {
    await renderStage();
    await act(async () => move("left", () => {}));
    await runNative();
    await frames();

    mockFails = true;
    await act(async () => move("right", () => void mockNative.push("apply")));
    await act(async () => mockEnd(true));
    await runNative();
    await runNative();
    expect(mockNative).toEqual(["take", "apply", "clear"]);
    expect(mockMotions).toBe(1);
    expect(shown.sliding).toBe(false);
  });

  it("keeps the picture a waiting move slides over when a move asked after it changes nothing", async () => {
    await renderStage();
    await act(async () => move("left", () => {}));
    await runNative();
    await frames();

    // During the slide, a Tab is picked, and then a Workspace that has gone by its turn.
    await act(async () => move("right", () => void mockNative.push("tab")));
    await act(async () => move("down", () => false));
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "take", "tab"]);
    expect(shown.sliding).toBe(true);

    await frames();
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "take", "tab", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("takes away a picture when nothing changes", async () => {
    await renderStage();
    await act(async () => move("left", () => false));
    await runNative();
    await runNative();
    expect(mockNative).toEqual(["take", "clear"]);
    expect(shown.sliding).toBe(false);
  });
});

describe("a slide turned around", () => {
  const AB = { from: "a", to: "b" };
  const BA = { from: "b", to: "a" };
  /** The slide from a to b, under way. */
  const slideToB = async () => {
    await renderStage();
    await act(async () => move("left", () => void mockNative.push("b"), AB));
    await runNative();
    await frames();
  };

  it("goes back at once, with no picture taken, and changes the content as it lands", async () => {
    await slideToB();
    await act(async () => move("right", () => void mockNative.push("a"), BA));
    await runNative();
    // The picture of a, still up, comes back: nothing is copied and nothing mounts on the way.
    expect(mockNative).toEqual(["take", "b"]);
    expect(mockCurves).toEqual(["from rest", "at speed"]);
    expect(shown.sliding).toBe(true);

    await act(async () => mockEnd(true));
    expect(mockNative).toEqual(["take", "b", "a"]);
    // The picture stays over the content until it is drawn.
    expect(shown.sliding).toBe(true);
    await frames();
    await runNative();
    expect(mockNative).toEqual(["take", "b", "a", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("goes on again as the content is kept, and leaves the way back unrun", async () => {
    await slideToB();
    await act(async () => move("right", () => void mockNative.push("a"), BA));
    await act(async () => shown.slide!.keep());
    expect(mockCurves).toEqual(["from rest", "at speed", "at speed"]);

    await act(async () => mockEnd(true));
    await frames();
    await runNative();
    expect(mockNative).toEqual(["take", "b", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("turns back once, however often its way back is asked", async () => {
    await slideToB();
    await act(async () => move("right", () => void mockNative.push("a"), BA));
    await act(async () => move("right", () => void mockNative.push("again"), BA));
    expect(mockMotions).toBe(2);

    await act(async () => mockEnd(true));
    await frames();
    await runNative();
    expect(mockNative).toEqual(["take", "b", "a", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("turns back again from its way on", async () => {
    await slideToB();
    await act(async () => move("right", () => void mockNative.push("a"), BA));
    await act(async () => shown.slide!.keep());
    await act(async () => move("right", () => void mockNative.push("a again"), BA));
    expect(mockMotions).toBe(4);

    await act(async () => mockEnd(true));
    await frames();
    await runNative();
    expect(mockNative).toEqual(["take", "b", "a again", "clear"]);
  });

  // The move was asked of b, which the content still is: the slide shows b before it starts.
  it("goes on to its content for a move asked elsewhere, which starts from there", async () => {
    await slideToB();
    await act(async () => move("right", () => void mockNative.push("a"), BA));
    await act(async () => move("left", () => void mockNative.push("c"), { from: "b", to: "c" }));
    await runNative();
    expect(mockCurves).toEqual(["from rest", "at speed", "at speed"]);
    expect(mockNative).toEqual(["take", "b"]);

    await act(async () => mockEnd(true));
    await runNative();
    await frames();
    expect(mockNative).toEqual(["take", "b", "take", "c"]);
    expect(mockCurves).toEqual(["from rest", "at speed", "at speed", "from rest"]);
    expect(shown.sliding).toBe(true);
  });

  it("is not the way back once the slide has ended: the move takes its own picture", async () => {
    await slideToB();
    await act(async () => mockEnd(true));
    await runNative();
    await act(async () => move("right", () => void mockNative.push("a"), BA));
    await frames();
    await runNative();
    expect(mockNative).toEqual(["take", "b", "clear", "take", "a"]);
    expect(mockCurves).toEqual(["from rest"]);
  });
});

describe("the header's strip", () => {
  /** How many views in the tree have the strip's background. */
  const strips = (view: Awaited<ReturnType<typeof renderStage>>) => {
    type Node = { props?: { style?: unknown }; children?: unknown[] | null };
    const count = (node: unknown): number => {
      if (Array.isArray(node)) return node.reduce((sum: number, each) => sum + count(each), 0);
      if (node === null || typeof node !== "object") return 0;
      const { props, children } = node as Node;
      const styles = [props?.style].flat(3) as ({ backgroundColor?: string } | undefined)[];
      const own = styles.some((each) => each?.backgroundColor === "#123456") ? 1 : 0;
      return own + count(children ?? []);
    };
    return count(view.toJSON());
  };

  it("shows the content's background behind the header while a slide is cut off there", async () => {
    const view = await renderStage("#123456");
    expect(strips(view)).toBe(0);
    await act(async () => move("down", () => {}));
    await runNative();
    expect(strips(view)).toBe(1);

    await frames();
    await act(async () => mockEnd(true));
    await runNative();
    expect(strips(view)).toBe(0);
  });

  it("stays away from a slide across, which nothing cuts off", async () => {
    const view = await renderStage("#123456");
    await act(async () => move("left", () => {}));
    await runNative();
    expect(strips(view)).toBe(0);
  });
});

describe("a zoom out", () => {
  it("covers the Pane screen's leaving with its picture, which goes once the zoom out ends", async () => {
    await renderStage();
    const covered: boolean[] = [];
    await act(async () =>
      shown.slide!.zoomOut("p1", { anchor: 100, scale: 1.5 }, (picture) => {
        covered.push(picture);
        mockNative.push("leave");
      }),
    );
    await runNative();
    expect(mockNative).toEqual(["take", "leave"]);
    expect(covered).toEqual([true]);
    // The picture stays whole until the canvas says its screen is back on top with its tile drawn.
    await frames();
    expect(mockMotions).toBe(0);
    await canvasShows();
    await frames();
    expect(mockMotions).toBe(0);
    expect(shown.sliding).toBe(false);
    // With no tile drawn on the canvas to shrink into, it waits for one, then fades.
    await act(async () => jest.advanceTimersByTime(300));
    expect(shown.sliding).toBe(true);

    await frames();
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "leave", "clear"]);
    expect(shown.sliding).toBe(false);
  });
});

describe("a zoom out's word that its picture moves", () => {
  it("comes as the picture starts to leave, not as the Pane screen goes", async () => {
    await renderStage();
    const moved = jest.fn();
    await act(async () => shown.slide!.zoomOut("p1", { anchor: 100, scale: 1.5 }, () => {}, moved));
    await runNative();
    await canvasShows();
    await frames();
    expect(moved).not.toHaveBeenCalled();

    // The stage has the move, and starts its motion two frames on.
    await act(async () => jest.advanceTimersByTime(300));
    expect(shown.sliding).toBe(true);
    expect(mockMotions).toBe(0);
    expect(moved).not.toHaveBeenCalled();

    await frames();
    expect(mockMotions).toBe(1);
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it("comes at once when the picture cannot be taken", async () => {
    await renderStage();
    mockFails = true;
    const moved = jest.fn();
    const covered: boolean[] = [];
    await act(async () =>
      shown.slide!.zoomOut("p1", { anchor: 100, scale: 1.5 }, (each) => covered.push(each), moved),
    );
    await runNative();
    expect(covered).toEqual([false]);
    expect(moved).toHaveBeenCalledTimes(1);
    expect(mockMotions).toBe(0);
  });

  it("comes as a Tab switch takes the stage from it", async () => {
    await renderStage();
    const moved = jest.fn();
    await act(async () => shown.slide!.zoomOut("p1", { anchor: 100, scale: 1.5 }, () => {}, moved));
    await runNative();
    expect(moved).not.toHaveBeenCalled();

    await act(async () => move("left", () => {}));
    expect(moved).toHaveBeenCalledTimes(1);
  });
});

describe("a zoom out and a Tab switch", () => {
  const zoomOut = () =>
    act(async () => shown.slide!.zoomOut("p1", { anchor: 100, scale: 1.5 }, () => {}));
  const frame = () => act(async () => jest.advanceTimersByTime(16));

  it("starts without the canvas's say once it has waited long enough", async () => {
    await renderStage();
    await zoomOut();
    await runNative();
    await act(async () => jest.advanceTimersByTime(300));
    for (let each = 0; each < 8; each += 1) await frame();
    await frames();
    expect(mockMotions).toBe(1);
    expect(shown.sliding).toBe(true);
  });

  it("gives the stage, and touch, to a Tab switch asked while the zoom out waits for its tile", async () => {
    await renderStage();
    await zoomOut();
    await runNative();
    await canvasShows();
    await frame();

    // A Tab is tapped before the zoom out has given up on its tile.
    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "apply"]);
    // The zoom out stops waiting, and starts nothing over the Tab's slide.
    for (let each = 0; each < 8; each += 1) await frame();
    await frames();
    await act(async () => mockEnd(true));
    await runNative();

    expect(mockNative).toEqual(["take", "take", "apply", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("lets a zoom out's motion end before a Tab switch asked during it takes its picture", async () => {
    await renderStage();
    await zoomOut();
    await runNative();
    await canvasShows();
    await act(async () => jest.advanceTimersByTime(300));
    for (let each = 0; each < 8; each += 1) await frame();
    await frames();
    expect(mockMotions).toBe(1);

    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    expect(mockNative).toEqual(["take"]);

    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "apply"]);
    expect(shown.sliding).toBe(true);

    await frames();
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take", "apply", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it("takes a zoom out's picture once the slide under way has ended", async () => {
    await renderStage();
    await act(async () => move("left", () => {}));
    await runNative();
    await frames();

    await zoomOut();
    await runNative();
    expect(mockNative).toEqual(["take"]);
    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "take"]);
  });
});

// No tile is laid out on this stage, so a held swipe has nothing to follow the finger over: the
// picture stays whole until the swipe ends. `pane-zoom-out.test.tsx` has the swipe that follows.
describe("a zoom out by a swipe from the left edge", () => {
  const far = { dx: 300, vx: 0 };
  const short = { dx: 60, vx: 0 };
  /** A Pane screen that tells `mockNative` what the swipe asks of it, in order. */
  const paneScreen = (holds = true) => ({
    hold: jest.fn(async () => {
      mockNative.push("hold");
      return holds;
    }),
    release: jest.fn(async (leaves: boolean) => void mockNative.push(leaves ? "leave" : "stay")),
    zoomOut: jest.fn(),
    moved: jest.fn(),
    back: jest.fn(),
  });
  const swipeOut = async (screen: SwipedScreen) => {
    let swipe: Swipe | null = null;
    await act(async () => {
      swipe = shown.slide!.swipeOut("p1", { anchor: 100, scale: 1.5 }, { x: 5, y: 300 }, screen);
    });
    return swipe!;
  };
  /** The swipe gives up on a tile to follow the finger over. */
  const waitForTile = () => act(async () => jest.advanceTimersByTime(300));

  it("zooms out as Zoom Out does when it is let go before its picture is up", async () => {
    await renderStage();
    const screen = paneScreen();
    const swipe = await swipeOut(screen);
    await act(async () => swipe.end(far));
    await runNative();
    await runNative();

    expect(screen.hold).not.toHaveBeenCalled();
    expect(screen.zoomOut).toHaveBeenCalledTimes(1);
    expect(mockNative).toEqual(["take", "clear"]);
    expect(mockMotions).toBe(0);
  });

  it("does nothing when it is let go short before its picture is up", async () => {
    await renderStage();
    const screen = paneScreen();
    const swipe = await swipeOut(screen);
    await act(async () => swipe.end(short));
    await runNative();
    await runNative();

    expect(screen.hold).not.toHaveBeenCalled();
    expect(screen.zoomOut).not.toHaveBeenCalled();
    expect(mockNative).toEqual(["take", "clear"]);
  });

  it("zooms out as Zoom Out does when the screen cannot be held", async () => {
    await renderStage();
    const screen = paneScreen(false);
    const swipe = await swipeOut(screen);
    await runNative();
    expect(mockNative).toEqual(["take", "hold"]);
    expect(screen.zoomOut).not.toHaveBeenCalled();

    await act(async () => swipe.end(far));
    expect(screen.zoomOut).toHaveBeenCalledTimes(1);
    expect(screen.release).not.toHaveBeenCalled();
  });

  it("holds the screen under its picture, and lets it leave as the swipe ends far enough", async () => {
    await renderStage();
    const screen = paneScreen();
    const swipe = await swipeOut(screen);
    await runNative();
    expect(mockNative).toEqual(["take", "hold"]);
    await waitForTile();
    expect(mockMotions).toBe(0);
    expect(screen.release).not.toHaveBeenCalled();

    await act(async () => swipe.end(far));
    expect(mockNative).toEqual(["take", "hold", "leave"]);
    expect(screen.moved).not.toHaveBeenCalled();
    await frames();
    expect(mockMotions).toBe(1);
    expect(screen.moved).toHaveBeenCalledTimes(1);
    expect(screen.zoomOut).not.toHaveBeenCalled();

    await act(async () => mockEnd(true));
    await runNative();
    expect(mockNative).toEqual(["take", "hold", "leave", "clear"]);
    expect(shown.sliding).toBe(false);
  });

  it.each([
    ["let go short", short],
    ["taken by the system", null],
  ])("shows the held screen again when the swipe is %s", async (_how, last) => {
    await renderStage();
    const screen = paneScreen();
    const swipe = await swipeOut(screen);
    await runNative();
    await waitForTile();

    await act(async () => swipe.end(last));
    await runNative();
    expect(mockNative).toEqual(["take", "hold", "stay", "clear"]);
    expect(mockMotions).toBe(0);
    expect(screen.zoomOut).not.toHaveBeenCalled();
    expect(shown.sliding).toBe(false);
  });

  it("gives the held screen back as a Tab switch takes the stage", async () => {
    await renderStage();
    const screen = paneScreen();
    await swipeOut(screen);
    await runNative();
    expect(mockNative).toEqual(["take", "hold"]);

    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    expect(mockNative).toEqual(["take", "hold", "stay", "take", "apply"]);
  });

  it("comes to nothing when a Tab switch is asked before its picture is up", async () => {
    await renderStage();
    const screen = paneScreen();
    const swipe = await swipeOut(screen);
    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    await runNative();
    expect(mockNative).toContain("apply");
    expect(screen.hold).not.toHaveBeenCalled();

    await act(async () => swipe.end(far));
    await runNative();
    expect(screen.zoomOut).not.toHaveBeenCalled();
  });

  it("comes to nothing when a Tab switch is asked after the screen could not be held", async () => {
    await renderStage();
    const screen = paneScreen(false);
    const swipe = await swipeOut(screen);
    await runNative();
    expect(mockNative).toEqual(["take", "hold"]);

    await act(async () => move("left", () => void mockNative.push("apply")));
    await runNative();
    expect(mockNative).toContain("apply");
    await act(async () => swipe.end(far));
    await runNative();
    expect(screen.zoomOut).not.toHaveBeenCalled();
  });

  it("takes the end of a swipe once", async () => {
    await renderStage();
    const screen = paneScreen(false);
    const swipe = await swipeOut(screen);
    await runNative();
    await act(async () => swipe.end(short));
    await act(async () => swipe.end(far));

    expect(screen.zoomOut).not.toHaveBeenCalled();
  });
});
