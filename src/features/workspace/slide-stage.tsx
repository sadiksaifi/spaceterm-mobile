import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, type LayoutChangeEvent } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { StillPicture, StillSource, type StillSourceRef } from "@/modules/still";

import {
  SlideContext,
  type ContentSlide,
  type Size,
  type Slide,
  type StageState,
} from "./content-slide";
import { slideStart, type SlideDirection } from "./slide";

/** A Tab switch slides across the width, quicker than a Workspace switch slides down the height. */
const TAB_SLIDE = { duration: 260, easing: Easing.inOut(Easing.cubic) };
const WORKSPACE_SLIDE = { duration: 380, easing: Easing.inOut(Easing.cubic) };

/**
 * Holds the Workspace's slides, for the session that switches Tabs and Workspaces and the frame
 * that draws the content between its header and bar.
 */
export function ContentSlideProvider({ children }: { children: ReactNode }) {
  const source = useRef<StillSourceRef>(null);
  const size = useRef<Size | null>(null);
  const [slide, setSlide] = useState<Slide | null>(null);
  const offset = useSharedValue(ZERO);
  const progress = useSharedValue(0);

  const take = async (direction: SlideDirection | null) => {
    const shown = size.current;
    if (direction === null || source.current === null || shown === null) return null;
    try {
      await source.current.take();
      return { direction, size: shown };
    } catch {
      return null;
    }
  };
  const clear = () => source.current?.clear().catch(() => {}) ?? Promise.resolve();
  /** Moves asked, the one sliding now, and whether its slide is under way. */
  const asked = useRef(0);
  const shown = useRef(0);
  const sliding = useRef(false);
  // The picture, out of sight where the slide left it, goes before it comes back to its place.
  const end = () =>
    void clear().then(() => {
      if (sliding.current || asked.current !== shown.current) return;
      offset.value = ZERO;
      progress.value = 0;
      setSlide(null);
    });

  const value = {
    slide: {
      move: (direction, apply) => {
        const move = (asked.current += 1);
        // The picture shows before `apply` changes the content, natively, so no frame shows the
        // change before the picture covers it.
        void take(direction).then((next) => {
          if (apply() !== false && next !== null) {
            cancelAnimation(progress);
            progress.value = 0;
            offset.value = slideStart(next.direction, next.size);
            shown.current = move;
            sliding.current = true;
            setSlide(next);
            return;
          }
          // Nothing moves. A slide under way goes on, without this picture of it; one that ended
          // while this move waited ends now. A move asked since takes over from this one.
          if (asked.current !== move) return;
          shown.current = move;
          if (!sliding.current) end();
          else if (next !== null) void clear();
        });
      },
    } satisfies ContentSlide,
    stage: {
      source,
      slide,
      offset,
      progress,
      size,
      onEnd: () => {
        sliding.current = false;
        // A move asked since has its picture up, or soon, and ends what is left.
        if (asked.current === shown.current) end();
      },
    },
  };
  return <SlideContext value={value}>{children}</SlideContext>;
}

const ZERO = { x: 0, y: 0 };

/**
 * The content between the header and the bar, which slides as `ContentSlideProvider` says. It
 * takes no touch while it moves.
 */
export function SlideStage({ children }: { children: ReactNode }) {
  const { stage } = use(SlideContext);
  if (stage === null) return children;
  return <Stage stage={stage}>{children}</Stage>;
}

function Stage({ stage, children }: { stage: StageState; children: ReactNode }) {
  const { slide, progress, offset, onEnd } = stage;
  useEffect(() => {
    if (slide === null) return;
    // The next content mounts in the frame after this one, and draws a frame or two late; the
    // picture covers it until then, and the slide starts once the frames come steadily.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const timing =
          slide.direction === "left" || slide.direction === "right" ? TAB_SLIDE : WORKSPACE_SLIDE;
        progress.value = withTiming(1, timing, (finished) => {
          if (finished) scheduleOnRN(onEnd);
        });
      });
    });
    return () => cancelAnimationFrame(frame);
    // A slide starts once, as its picture shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide]);
  const content = useAnimatedStyle(() => {
    const left = 1 - progress.value;
    return {
      transform: [{ translateX: offset.value.x * left }, { translateY: offset.value.y * left }],
    };
  });
  const picture = useAnimatedStyle(() => ({
    transform: [
      { translateX: -offset.value.x * progress.value },
      { translateY: -offset.value.y * progress.value },
    ],
  }));
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    stage.size.current = { width: nativeEvent.layout.width, height: nativeEvent.layout.height };
  };
  // The source takes the picture and shows it at once in the picture view inside it, over the
  // content, before the content changes. The picture stays where the slide leaves it, out of
  // sight, until it is cleared.
  return (
    <StillSource ref={stage.source} style={styles.stage} onLayout={onLayout} collapsable={false}>
      <Animated.View style={[styles.fill, content]} pointerEvents={slide ? "none" : "auto"}>
        {children}
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, picture]} pointerEvents="none">
        <StillPicture style={styles.fill} />
      </Animated.View>
    </StillSource>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: "hidden" },
  fill: { flex: 1 },
});
