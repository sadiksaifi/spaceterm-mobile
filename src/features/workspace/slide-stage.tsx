import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, type LayoutChangeEvent } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { StillPicture, StillSource, type StillSourceRef } from "@/modules/still";

import {
  SlideContext,
  type ContentSlide,
  type Rect,
  type Size,
  type Slide,
  type SlideMotion,
  type StageState,
  type ViewHandle,
} from "./content-slide";
import { slideStart } from "./slide";
import { shrinkFrame, SHRINK_DIM } from "./zoom-out";

/** A Tab switch slides across the width, quicker than a Workspace switch slides down the height. */
const TAB_SLIDE = { duration: 260, easing: Easing.inOut(Easing.cubic) };
const WORKSPACE_SLIDE = { duration: 380, easing: Easing.inOut(Easing.cubic) };
/**
 * The system's zoom out, measured on iOS 26: a critically damped spring of about 25 rad/s, at rest
 * in about 0.3 s. The tile's Close button then fades in over the picture's last place.
 */
const SHRINK = { stiffness: 625, damping: 50, mass: 1, overshootClamping: true };
const SHRINK_FADE = { duration: 120 };
/** A zoom out with no tile to shrink into fades. */
const FADE = { duration: 200 };

/**
 * Holds the Workspace's slides, for the session that switches Tabs and Workspaces and the frame
 * that draws the content between its header and bar.
 */
export function ContentSlideProvider({ children }: { children: ReactNode }) {
  const source = useRef<StillSourceRef>(null);
  const content = useRef<ViewHandle>(null);
  const size = useRef<Size | null>(null);
  const [tiles] = useState(() => new Map<string, ViewHandle>());
  const [slide, setSlide] = useState<Slide | null>(null);
  const offset = useSharedValue(ZERO);
  const progress = useSharedValue(0);

  /** Takes a picture of what shows, and gives the size it shows at. */
  const take = async () => {
    const shown = size.current;
    if (source.current === null || shown === null) return null;
    try {
      await source.current.take();
      return shown;
    } catch {
      return null;
    }
  };
  const clear = () => source.current?.clear().catch(() => {}) ?? Promise.resolve();
  /**
   * The moves asked, by number: the last one asked, the last one that changed the content, the
   * ones still to decide whether they change it, the ones still waiting for their picture or their
   * tile, and the one whose motion is under way, which owns it until its own end. A move changes
   * the content only once every later move has decided, and only if none of them changed it: the
   * picture up then shows what was there before it. A move that waited while a later one was asked
   * starts nothing. The picture goes, and the content takes touch again, once no move waits and
   * none is under way.
   */
  const asked = useRef(0);
  const applied = useRef(0);
  const [deciding] = useState(() => new Map<number, Promise<void>>());
  const [waiting] = useState(() => new Set<number>());
  const running = useRef<number | null>(null);
  /** A new move: its number, and what it calls once it has changed the content, or will not. */
  const ask = () => {
    const move = (asked.current += 1);
    let decide = () => {};
    deciding.set(move, new Promise<void>((done) => (decide = done)));
    waiting.add(move);
    return {
      move,
      decided: (changed: boolean) => {
        if (changed) applied.current = move;
        deciding.delete(move);
        decide();
      },
    };
  };
  /** Whether `move` may change the content, once every move asked after it has decided. */
  const mayApply = async (move: number) => {
    for (;;) {
      const later = [...deciding].flatMap(([each, decided]) => (each > move ? [decided] : []));
      if (later.length === 0) return applied.current < move;
      await Promise.all(later);
    }
  };
  /** Whether a move asked after `move` changed the content, waits, or is under way. */
  const overtaken = (move: number) =>
    applied.current > move ||
    (running.current !== null && running.current > move) ||
    [...waiting].some((each) => each > move);
  // The picture, out of sight where the move left it, goes before it comes back to its place.
  const end = () =>
    void clear().then(() => {
      if (running.current !== null || waiting.size > 0) return;
      offset.value = ZERO;
      progress.value = 0;
      setSlide(null);
    });
  /** `move` has come to nothing: it ends what is left unless another move is under way. */
  const settle = (move: number) => {
    waiting.delete(move);
    if (running.current === null && waiting.size === 0) end();
  };
  /** Starts `next`, the move `move` asked for, over its picture. */
  const start = (move: number, next: SlideMotion) => {
    waiting.delete(move);
    cancelAnimation(progress);
    progress.value = 0;
    offset.value = next.kind === "slide" ? slideStart(next.direction, next.size) : ZERO;
    running.current = move;
    setSlide({ ...next, move });
  };

  const value = {
    slide: {
      move: (direction, apply) => {
        const { move, decided } = ask();
        // The picture shows before `apply` changes the content, natively, so no frame shows the
        // change before the picture covers it.
        void (direction === null ? Promise.resolve(null) : take()).then(async (taken) => {
          const changed = (await mayApply(move)) && apply() !== false;
          decided(changed);
          if (changed && direction !== null && taken !== null && !overtaken(move)) {
            start(move, { kind: "slide", direction, size: taken });
            return;
          }
          // Nothing moves. A move under way goes on, without this picture of it.
          if (running.current !== null && taken !== null && !overtaken(move)) void clear();
          settle(move);
        });
      },
      zoomOut: (pane, fit, apply) => {
        const { move, decided } = ask();
        // The tile's place, measured as the canvas lays it out under the Pane screen; a canvas
        // that never showed lays it out only once it is on top, a frame or two after.
        const place = () => {
          const tile = tiles.get(pane);
          return tile === undefined ? Promise.resolve(null) : measureFrom(content.current, tile);
        };
        void Promise.all([take(), place()]).then(async ([taken, early]) => {
          // A later move that changed the content has taken the Pane screen's place already.
          const applies = await mayApply(move);
          if (applies) apply(taken !== null);
          decided(applies);
          if (!applies || taken === null) return settle(move);
          // A move asked meanwhile has taken its own picture over this one, and owns the stage.
          let tile = early;
          for (let tries = 0; tile === null && tries < PLACE_TRIES; tries += 1) {
            await nextFrame();
            if (overtaken(move)) return settle(move);
            tile = await place();
          }
          if (overtaken(move)) return settle(move);
          start(move, { kind: "shrink", size: taken, tile, fit });
        });
      },
    } satisfies ContentSlide,
    stage: {
      source,
      content,
      slide,
      offset,
      progress,
      size,
      onEnd: (move: number) => {
        // A move started since has cancelled this one's motion, which may still report its end.
        if (move !== running.current) return;
        running.current = null;
        // A move asked since has its picture up, or soon, and ends what is left.
        if (waiting.size === 0) end();
      },
    },
    tiles,
  };
  return <SlideContext value={value}>{children}</SlideContext>;
}

const ZERO = { x: 0, y: 0 };
/** Frames a zoom out waits for its tile's place, under its picture, before it fades instead. */
const PLACE_TRIES = 6;

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** Where `view` is in `from`, or `null` when either is not laid out. */
function measureFrom(from: ViewHandle | null, view: ViewHandle): Promise<Rect | null> {
  const window = (each: ViewHandle) =>
    new Promise<Rect>((done) =>
      each.measureInWindow((x, y, width, height) => done({ x, y, width, height })),
    );
  if (from === null) return Promise.resolve(null);
  return Promise.all([window(from), window(view)]).then(([origin, place]) =>
    place.width > 0 && place.height > 0
      ? { ...place, x: place.x - origin.x, y: place.y - origin.y }
      : null,
  );
}

/**
 * The content between the header and the bar, which moves as `ContentSlideProvider` says. It
 * takes no touch while it moves.
 */
export function SlideStage({ children }: { children: ReactNode }) {
  const { stage } = use(SlideContext);
  if (stage === null) return children;
  return <Stage stage={stage}>{children}</Stage>;
}

function Stage({ stage, children }: { stage: StageState; children: ReactNode }) {
  const { slide, progress, offset, onEnd } = stage;
  const fade = useSharedValue(1);
  const shape = useSharedValue<{ size: Size; tile: Rect; anchor: number; scale: number } | null>(
    null,
  );
  const [bounds, setBounds] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    if (slide === null) {
      shape.value = null;
      fade.value = 1;
      return;
    }
    // A move that takes over from another starts with its picture whole.
    cancelAnimation(fade);
    fade.value = 1;
    shape.value =
      slide.kind === "shrink" && slide.tile !== null
        ? { size: slide.size, tile: slide.tile, ...slide.fit }
        : null;
    // The next content mounts in the frame after this one, and draws a frame or two late; the
    // picture covers it until then, and the move starts once the frames come steadily.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const { move } = slide;
        const done = (finished?: boolean) => {
          "worklet";
          if (finished) scheduleOnRN(onEnd, move);
        };
        if (slide.kind === "slide") {
          const horizontal = slide.direction === "left" || slide.direction === "right";
          progress.value = withTiming(1, horizontal ? TAB_SLIDE : WORKSPACE_SLIDE, done);
        } else if (slide.tile === null) {
          fade.value = withTiming(0, FADE, done);
        } else {
          progress.value = withSpring(1, SHRINK, (finished) => {
            if (finished) fade.value = withTiming(0, SHRINK_FADE, done);
          });
        }
      });
    });
    return () => cancelAnimationFrame(frame);
    // A move starts once, as its picture shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide]);
  const content = useAnimatedStyle(() => {
    const left = 1 - progress.value;
    return {
      transform: [{ translateX: offset.value.x * left }, { translateY: offset.value.y * left }],
    };
  });
  const dim = useAnimatedStyle(() => ({
    opacity: shape.value === null ? 0 : SHRINK_DIM * (1 - progress.value),
  }));
  const clip = useAnimatedStyle(() => {
    if (shape.value === null) return { left: 0, top: 0, right: 0, bottom: 0, borderRadius: 0 };
    const { clip: rect, radius } = shrinkFrame(shape.value, progress.value);
    const { width, height } = shape.value.size;
    return {
      left: rect.x,
      top: rect.y,
      right: width - rect.x - rect.width,
      bottom: height - rect.y - rect.height,
      borderRadius: radius,
    };
  });
  const picture = useAnimatedStyle(() => {
    if (shape.value === null) {
      return {
        opacity: fade.value,
        transform: [
          { translateX: -offset.value.x * progress.value },
          { translateY: -offset.value.y * progress.value },
          { scale: 1 },
        ],
      };
    }
    const { clip: rect, picture: place } = shrinkFrame(shape.value, progress.value);
    const { width, height } = shape.value.size;
    // A scale is about the view's center: the shift puts its top-left corner at `place`.
    const shift = (1 - place.scale) / 2;
    return {
      opacity: fade.value,
      transform: [
        { translateX: place.x - rect.x - shift * width },
        { translateY: place.y - rect.y - shift * height },
        { scale: place.scale },
      ],
    };
  });
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    const { width, height } = nativeEvent.layout;
    stage.size.current = { width, height };
    setBounds({ width, height });
  };
  // The source takes the picture and shows it at once in the picture view inside it, over the
  // content, before the content changes. The picture stays where the move leaves it, out of
  // sight or faded, until it is cleared.
  return (
    <StillSource ref={stage.source} style={styles.stage} onLayout={onLayout} collapsable={false}>
      <Animated.View
        ref={stage.content}
        style={[styles.fill, content]}
        pointerEvents={slide ? "none" : "auto"}
      >
        {children}
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, styles.dim, dim]} pointerEvents="none" />
      <Animated.View style={[styles.clip, clip]} pointerEvents="none">
        <Animated.View style={[styles.picture, bounds, picture]}>
          <StillPicture style={styles.fill} />
        </Animated.View>
      </Animated.View>
    </StillSource>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: "hidden" },
  fill: { flex: 1 },
  dim: { backgroundColor: "black" },
  clip: { position: "absolute", overflow: "hidden" },
  picture: { position: "absolute", left: 0, top: 0 },
});
