import { use, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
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

import type { SplitSide, Tab } from "@/shared/machines/model";

import {
  CANVAS,
  canvasLayout,
  entrance,
  reveal,
  type Point,
  type Rect,
  type Tile,
} from "../canvas";
import { BarInset, HeaderInset } from "../frame-model";
import { splitOf } from "../layout";

/** The space above the tiles, under the header. */
const GAP_TOP = 8;
/** The space under the tiles, above the bar. */
const BOTTOM = 8;
const MOTION = { duration: 320 };

export type TileProps = {
  tile: Tile;
  /** The snapshot's height: the tile's, less its name under it. */
  snapshotHeight: number;
};

/**
 * A Tab's Panes as tiles on a canvas at least as large as the space between the header and the
 * bar, which scrolls both ways when the tiles need more. It sits 16 points from the left edge and
 * runs under the right one when it is wider than the screen. A Pane split from another comes in
 * as `entrance` says and the canvas scrolls just enough to show it; the tiles move into place as
 * Panes come and go. A tap on the canvas outside the tiles reports `onEmpty`.
 */
export function CanvasView({
  tab,
  renderTile,
  onEmpty,
}: {
  tab: Tab;
  renderTile: (props: TileProps) => ReactNode;
  onEmpty: () => void;
}) {
  const inset = use(BarInset);
  // On iOS the canvas runs under the header, so the tiles scroll under its glass.
  const top = use(HeaderInset) + GAP_TOP;
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const offset = useRef<Point>({ x: 0, y: 0 });
  const vertical = useRef<ComponentRef<typeof ScrollView>>(null);
  const horizontal = useRef<ComponentRef<typeof ScrollView>>(null);
  const split = splitOf(tab.panes);
  const view = {
    width: Math.max(viewport.width - 2 * CANVAS.side, 0),
    height: Math.max(viewport.height - top - BOTTOM - inset, 0),
  };
  const layout = split === null || view.width === 0 ? null : canvasLayout(split, view);
  const content = {
    width: (layout?.width ?? 0) + 2 * CANVAS.side,
    height: (layout?.height ?? 0) + top + BOTTOM + inset,
  };

  // Where each tile was at the last render, to bring a new one in from beside its source.
  const before = useRef<Record<string, Rect> | null>(null);
  const visible: Rect = {
    x: offset.current.x - CANVAS.side,
    y: offset.current.y - top,
    width: viewport.width,
    height: viewport.height - inset - top,
  };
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
  useEffect(() => {
    if (layout === null) return;
    before.current = Object.fromEntries(layout.tiles.map(({ pane, ...rect }) => [pane.id, rect]));
  });

  // Scroll just far enough to show a new tile, with the margins around it.
  useEffect(() => {
    if (arrived === "" || layout === null) return;
    const tile = layout.tiles.find(({ pane }) => arrived.split(" ").includes(pane.id));
    if (tile === undefined) return;
    const rect = {
      x: tile.x,
      y: tile.y,
      width: tile.width + 2 * CANVAS.side,
      height: tile.height + top + BOTTOM + inset,
    };
    const next = reveal(rect, offset.current, viewport, content);
    if (next === null) return;
    if (horizontal.current === null) {
      vertical.current?.scrollTo({ x: next.x, y: next.y, animated: true });
    } else {
      horizontal.current.scrollTo({ x: next.x, animated: true });
      vertical.current?.scrollTo({ y: next.y, animated: true });
    }
    // Only a new arrival scrolls; the layout it reads is this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrived]);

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
            return (
              <Animated.View
                key={tile.pane.id}
                layout={LinearTransition.duration(MOTION.duration)}
                entering={arrival && enteringFrom(arrival.from, top)}
                exiting={FadeOut.duration(200)}
                style={[
                  styles.tile,
                  {
                    left: tile.x + CANVAS.side,
                    top: tile.y + top,
                    width: tile.width,
                    height: tile.height,
                    zIndex: arrival?.under ? 0 : 1,
                  },
                ]}
              >
                {renderTile({ tile, snapshotHeight: tile.height - CANVAS.label })}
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
    };
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) =>
    setViewport({ width: nativeEvent.layout.width, height: nativeEvent.layout.height });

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

/** A tile's way in from `from`, in the canvas's content coordinates less its margins. */
function enteringFrom(from: Rect, top: number) {
  const x = from.x + CANVAS.side;
  const y = from.y + top;
  return (values: EntryAnimationsValues) => {
    "worklet";
    return {
      initialValues: { originX: x, originY: y, width: from.width, height: from.height },
      animations: {
        originX: withTiming(values.targetOriginX, MOTION),
        originY: withTiming(values.targetOriginY, MOTION),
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
