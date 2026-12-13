import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  Dimensions,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, {
  FadeOut,
  LayoutAnimationConfig,
  LinearTransition,
  withTiming,
  type EntryAnimationsValues,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import type { SplitSide, Tab } from "@/shared/machines/model";

import {
  CANVAS,
  canvasLayout,
  entrance,
  namedTiles,
  reveal,
  tilesIn,
  visibleArea,
  type Point,
  type Rect,
  type Size,
  type Tile,
} from "../canvas";
import { BarInset, HeaderInset } from "../frame-model";
import { splitOf } from "../layout";
import { usePaneNameBand } from "../pane-name";

/** The space above the tiles, under the header. */
const GAP_TOP = 8;
/** The space under the tiles, above the bar, so a tile scrolled to the end clears the bar. */
const BOTTOM = 24;
const MOTION = { duration: 320 };

/** The canvas's size, and the window's size it was measured in. */
type Measured = { window: Size; viewport: Size };

/**
 * The size the canvas was last laid out at, and the window's size then. Each Tab's canvas mounts
 * anew, and hears its size a frame or more after: until then it has no layout and draws no tile,
 * so a Tab that takes another's place with no slide over it, as after Close Tab, showed an empty
 * page first. Every canvas fills the same space, so one that mounts starts at the size the last
 * one had, as long as the window is the size it was, and draws its tiles as it mounts.
 */
let lastSize: Measured = { window: { width: 0, height: 0 }, viewport: { width: 0, height: 0 } };

export type TileProps = {
  tile: Tile;
  /** The snapshot's height: the tile's, less the space its name takes under it. */
  snapshotHeight: number;
  /** The line height the name is set at, in sp, where the platform sets one: see `NameBand`. */
  nameLineHeight?: number;
  /** While a new tile comes out from under its source, its name waits, so the names don't overlap. */
  nameHidden: boolean;
};

/**
 * A Tab's Panes as tiles on a canvas at least as large as the space between the header and the
 * bar, which scrolls both ways when the tiles need more. It sits 16 points from the left edge and
 * runs under the right one when it is wider than the screen. A Pane split from another comes in
 * as `entrance` says and the canvas scrolls just enough to show it; the tiles move into place as
 * Panes come and go. A tap on the canvas outside the tiles reports `onEmpty`. While the screen of
 * the Pane `covered` is over the canvas, the canvas keeps that Pane's tile in view, so Zoom Out
 * lands on a tile the person can see. While `held`, as while a swipe takes a Pane's screen back to
 * its tile and it lands there, the tiles keep the space they had for their names, so the screen
 * lands where it aimed; let go, they take the space for the names now and keep the tile in view.
 * `onBand` hears the height of that space for the Tab each time it changes, kept or not. `onShown` hears the
 * Panes whose tiles are on screen each time they change, a tile on its way to a new place counting
 * where it moves from too, with the window's size the canvas measured itself in.
 */
export function CanvasView({
  tab,
  covered = null,
  held = false,
  renderTile,
  onEmpty,
  onBand,
  onShown,
}: {
  tab: Tab;
  covered?: string | null;
  held?: boolean;
  renderTile: (props: TileProps) => ReactNode;
  onEmpty: () => void;
  onBand?: (tab: string, height: number) => void;
  onShown?: (panes: ReadonlySet<string>, window: Size) => void;
}) {
  const inset = use(BarInset);
  // On iOS the canvas runs under the header, so the tiles scroll under its glass.
  const header = use(HeaderInset);
  const top = header + GAP_TOP;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [measured, setMeasured] = useState<Measured>(() =>
    lastSize.window.width === windowWidth && lastSize.window.height === windowHeight
      ? lastSize
      : { window: { width: windowWidth, height: windowHeight }, viewport: { width: 0, height: 0 } },
  );
  const { viewport } = measured;
  const offset = useRef<Point>({ x: 0, y: 0 });
  // Where the scroll view says it is. `offset` runs ahead of it to where a scroll was asked to go,
  // so a scroll asked right after measures from there, while the cards on screen are where this is.
  const scrolled = useRef<Point>({ x: 0, y: 0 });
  const vertical = useRef<ComponentRef<typeof ScrollView>>(null);
  const horizontal = useRef<ComponentRef<typeof ScrollView>>(null);
  const split = splitOf(tab.panes);
  const view = {
    width: Math.max(viewport.width - 2 * CANVAS.side, 0),
    height: Math.max(viewport.height - top - BOTTOM - inset, 0),
  };
  const named = usePaneNameBand(namedTiles(split, view));
  // While `held`, the tiles keep the space for the names they had, so they stay where they are.
  const [kept, keep] = useState(named);
  const moved = kept.height !== named.height || kept.lineHeight !== named.lineHeight;
  if (!held && moved) keep(named);
  const band = held ? kept : named;
  const layout = split === null || view.width === 0 ? null : canvasLayout(split, view, band.height);
  const tellBand = useEffectEvent((tab: string, height: number) => onBand?.(tab, height));
  useEffect(() => tellBand(tab.id, band.height), [tab.id, band.height]);
  const content = {
    width: (layout?.width ?? 0) + 2 * CANVAS.side,
    height: (layout?.height ?? 0) + top + BOTTOM + inset,
  };

  // Where each tile was at the last render, to bring a new one in from beside its source.
  const before = useRef<Record<string, Rect> | null>(null);
  const visible = visibleArea(
    offset.current,
    viewport,
    { top: header, bottom: inset },
    { x: CANVAS.side, y: top },
  );
  const arrivals = new Map<string, { from: Rect; under: boolean }>();
  if (layout !== null && before.current !== null) {
    for (const tile of layout.tiles) {
      const { pane } = tile;
      if (before.current[pane.id] !== undefined || pane.source === null) continue;
      if (pane.side !== "right" && pane.side !== "down") continue;
      arrivals.set(pane.id, entrance(tile, pane.side, pane.source, before.current, visible));
    }
  }
  const arrived = [...arrivals.keys()].join(" ");

  // A tile that comes out from under its source stays under it, its name hidden, until its way
  // in ends. A timer stands in for an animation that never reports its end.
  const [emerging, setEmerging] = useState<ReadonlySet<string>>(new Set());
  const under = [...arrivals].flatMap(([id, { under }]) => (under ? [id] : [])).join(" ");
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const emerged = useCallback(
    (id: string) =>
      setEmerging((all) => (all.has(id) ? new Set([...all].filter((each) => each !== id)) : all)),
    [],
  );
  useEffect(() => {
    if (under === "") return;
    const ids = under.split(" ");
    setEmerging((all) => new Set([...all, ...ids]));
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      ids.forEach(emerged);
    }, MOTION.duration * 3);
    timers.current.add(timer);
  }, [under, emerged]);
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  useEffect(() => {
    if (layout === null) return;
    before.current = Object.fromEntries(layout.tiles.map(({ pane, ...rect }) => [pane.id, rect]));
  });

  /** Scrolls just far enough to show the tile of `ids`' first Pane, with the margins around it. */
  const show = (ids: readonly string[], animated: boolean) => {
    const tile = layout?.tiles.find(({ pane }) => ids.includes(pane.id));
    if (tile === undefined) return;
    const rect = {
      x: tile.x,
      y: tile.y,
      width: tile.width + 2 * CANVAS.side,
      height: tile.height + top + BOTTOM + inset,
    };
    const next = reveal(rect, offset.current, viewport, content);
    if (next === null) return;
    // The offset is read before the scroll view reports it, as by a scroll asked right after.
    offset.current = next;
    if (horizontal.current === null) {
      vertical.current?.scrollTo({ x: next.x, y: next.y, animated });
    } else {
      horizontal.current.scrollTo({ x: next.x, animated });
      vertical.current?.scrollTo({ y: next.y, animated });
    }
  };
  useEffect(() => {
    if (arrived !== "") show(arrived.split(" "), true);
    // Only a new arrival scrolls; the layout it reads is this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrived]);
  // Under a Pane's screen, at once: nobody sees the canvas move.
  const laidOut = layout !== null;
  const coveredTile = layout?.tiles.find(({ pane }) => pane.id === covered);
  const coveredPlace =
    coveredTile === undefined
      ? null
      : `${coveredTile.x} ${coveredTile.y} ${coveredTile.width} ${coveredTile.height}`;
  useEffect(() => {
    if (covered !== null && laidOut) show([covered], false);
    // The Pane's tile is shown as its screen settles over the canvas, and as the canvas is laid out
    // under it, to another size, or with the tile in another place, as when a larger text size
    // makes room for the names of the tiles above it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [covered, laidOut, viewport.width, viewport.height, coveredPlace]);
  // The Pane last covered, which a Pane screen held over the canvas leaves for.
  const left = useRef<string | null>(null);
  useEffect(() => {
    if (covered !== null) left.current = covered;
  }, [covered]);
  useEffect(() => {
    if (held || covered !== null || left.current === null || !laidOut) return;
    // Let go with no Pane over the canvas: the screen has left for the tile, which then takes its
    // place for the names' space now, so it is kept in view there. A Pane still covered is shown
    // as above.
    show([left.current], true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held]);

  // The Panes on screen, told only when they change, so a scroll costs no more than this check.
  const told = useRef<string | null>(null);
  const tellShown = () => {
    if (layout === null || onShown === undefined) return;
    const area = visibleArea(
      scrolled.current,
      viewport,
      { top: header, bottom: inset },
      { x: CANVAS.side, y: top },
    );
    const panes = [...new Set(tilesIn([...layout.tiles, ...movingFrom.current], area))];
    const key = `${measured.window.width}x${measured.window.height} ${panes.join(" ")}`;
    if (key === told.current) return;
    told.current = key;
    onShown(new Set(panes), measured.window);
  };
  // As the canvas is when the tiles' move ends, which may be another size by then.
  const tellShownNow = useEffectEvent(tellShown);
  // Where the tiles were placed last, and where tiles still moving to their new places move from.
  // A tile on screen where it moves from is on screen until its move ends.
  const placedLast = useRef<readonly Tile[] | null>(null);
  const movingFrom = useRef<readonly Tile[]>([]);
  const placed =
    layout?.tiles
      .map(({ pane, x, y, width, height }) => `${pane.id} ${x} ${y} ${width} ${height}`)
      .join("\n") ?? "";
  useEffect(() => {
    if (layout === null) return;
    const last = placedLast.current;
    placedLast.current = layout.tiles;
    if (last === null) return;
    movingFrom.current = [...movingFrom.current, ...last];
    const moved = setTimeout(() => {
      movingFrom.current = [];
      tellShownNow();
    }, MOTION.duration);
    return () => clearTimeout(moved);
    // Only a new placement moves the tiles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placed]);

  useEffect(tellShown);

  const tiles =
    layout === null ? null : (
      <Pressable
        onPress={onEmpty}
        accessible={false}
        style={{ width: content.width, height: content.height }}
      >
        <LayoutAnimationConfig skipEntering>
          {layout.tiles.map((tile) => {
            const arrival = arrivals.get(tile.pane.id);
            const beneath = arrival?.under === true || emerging.has(tile.pane.id);
            return (
              <Animated.View
                key={tile.pane.id}
                layout={LinearTransition.duration(MOTION.duration)}
                entering={
                  arrival &&
                  enteringFrom(arrival.from, top, arrival.under ? tile.pane.id : null, emerged)
                }
                exiting={FadeOut.duration(200)}
                style={[
                  styles.tile,
                  {
                    left: tile.x + CANVAS.side,
                    top: tile.y + top,
                    width: tile.width,
                    height: tile.height,
                    zIndex: beneath ? 0 : 1,
                  },
                ]}
              >
                {renderTile({
                  tile,
                  snapshotHeight: tile.height - band.height,
                  nameLineHeight: band.lineHeight,
                  nameHidden: beneath,
                })}
              </Animated.View>
            );
          })}
        </LayoutAnimationConfig>
      </Pressable>
    );

  const onScroll =
    (axis: "x" | "y" | "both") =>
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { x, y } = nativeEvent.contentOffset;
      offset.current = {
        x: axis === "y" ? offset.current.x : x,
        y: axis === "x" ? offset.current.y : y,
      };
      scrolled.current = {
        x: axis === "y" ? scrolled.current.x : x,
        y: axis === "x" ? scrolled.current.y : y,
      };
      tellShown();
    };
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    const { width, height } = nativeEvent.layout;
    // The window as it is now, which a render may have yet to hear of.
    const window = Dimensions.get("window");
    const next = {
      window: { width: window.width, height: window.height },
      viewport: { width, height },
    };
    lastSize = next;
    setMeasured((now) =>
      now.viewport.width === width &&
      now.viewport.height === height &&
      now.window.width === window.width &&
      now.window.height === window.height
        ? now
        : next,
    );
  };

  // iOS scrolls both ways in one view. Android's scroll views take one axis each.
  return Platform.OS === "ios" ? (
    <ScrollView
      ref={vertical}
      style={styles.fill}
      onLayout={onLayout}
      onScroll={onScroll("both")}
      scrollEventThrottle={16}
      // The content sets its own width, so the view scrolls sideways as well.
      contentContainerStyle={{ width: content.width, height: content.height }}
      directionalLockEnabled
      contentInsetAdjustmentBehavior="never"
      showsHorizontalScrollIndicator={false}
    >
      {tiles}
    </ScrollView>
  ) : (
    <View style={styles.fill} onLayout={onLayout}>
      <ScrollView ref={vertical} onScroll={onScroll("y")} scrollEventThrottle={16}>
        <ScrollView
          ref={horizontal}
          horizontal
          nestedScrollEnabled
          onScroll={onScroll("x")}
          scrollEventThrottle={16}
          showsHorizontalScrollIndicator={false}
        >
          {tiles}
        </ScrollView>
      </ScrollView>
    </View>
  );
}

/**
 * A tile's way in from `from`, in the canvas's content coordinates less its margins. `onEnd` gets
 * `id` once it ends, when it is given.
 */
function enteringFrom(from: Rect, top: number, id: string | null, onEnd: (id: string) => void) {
  const x = from.x + CANVAS.side;
  const y = from.y + top;
  return (values: EntryAnimationsValues) => {
    "worklet";
    return {
      initialValues: { originX: x, originY: y, width: from.width, height: from.height },
      animations: {
        originX: withTiming(values.targetOriginX, MOTION),
        originY: withTiming(values.targetOriginY, MOTION, () => {
          if (id !== null) scheduleOnRN(onEnd, id);
        }),
        width: withTiming(values.targetWidth, MOTION),
        height: withTiming(values.targetHeight, MOTION),
      },
    };
  };
}

/** Which half of a tile a split adds its Pane to, for the overlay that shows it. */
export function splitHalf(side: SplitSide, width: number, height: number): Rect {
  return side === "right"
    ? { x: width / 2, y: 0, width: width / 2, height }
    : { x: 0, y: height / 2, width, height: height / 2 };
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tile: { position: "absolute" },
});
