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

const SLIDE = { duration: 380, easing: Easing.inOut(Easing.cubic) };

/** The slide the next Workspace takes over, from the one it replaces. */
let arriving: Slide | null = null;

/**
 * Holds a Workspace's slides, for the session that switches Tabs and Workspaces and the frame
 * that draws the content between its header and bar. A Workspace that comes in from another's
 * sheet starts with the slide that one left it.
 */
export function ContentSlideProvider({ children }: { children: ReactNode }) {
  const source = useRef<StillSourceRef>(null);
  const size = useRef<Size | null>(null);
  const [arrived] = useState(() => arriving);
  const [slide, setSlide] = useState<Slide | null>(arrived);
  const offset = useSharedValue(arrived ? slideStart(arrived.direction, arrived.size) : ZERO);
  const progress = useSharedValue(0);
  const cover = useSharedValue(arrived ? 1 : 0);
  useEffect(() => {
    if (arriving === arrived) arriving = null;
  }, [arrived]);

  const take = async (direction: SlideDirection | null) => {
    const shown = size.current;
    if (direction === null || source.current === null || shown === null) return null;
    try {
      return { picture: await source.current.take(), direction, size: shown };
    } catch {
      return null;
    }
  };

  const value = {
    slide: {
      move: (direction, apply) => {
        void take(direction).then((next) => {
          if (next !== null) {
            cancelAnimation(progress);
            progress.value = 0;
            offset.value = slideStart(next.direction, next.size);
            cover.value = 1;
            setSlide(next);
          }
          apply();
        });
      },
      leave: (direction, replace) => {
        void take(direction).then((next) => {
          arriving = next;
          if (!replace()) arriving = null;
        });
      },
    } satisfies ContentSlide,
    stage: {
      source,
      slide,
      offset,
      progress,
      cover,
      size,
      onEnd: () => setSlide(null),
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
  const { slide, offset, progress, cover, onEnd } = stage;
  useEffect(() => {
    if (slide === null) return;
    // The next content mounts in the frame after this one, and draws a frame or two late; the
    // picture covers it until then, and the slide starts once the frames come steadily.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        progress.value = withTiming(1, SLIDE, (finished) => {
          if (!finished) return;
          // The picture hides before it comes back to its place, empty, for the next slide.
          cover.value = 0;
          offset.value = ZERO;
          progress.value = 0;
          scheduleOnRN(onEnd);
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
    opacity: cover.value,
    transform: [
      { translateX: -offset.value.x * progress.value },
      { translateY: -offset.value.y * progress.value },
    ],
  }));
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    stage.size.current = { width: nativeEvent.layout.width, height: nativeEvent.layout.height };
  };
  // The source takes the picture and shows it at once in the picture view inside it, over the
  // content, before the content changes.
  return (
    <StillSource ref={stage.source} style={styles.stage} onLayout={onLayout} collapsable={false}>
      <Animated.View style={[styles.fill, content]} pointerEvents={slide ? "none" : "auto"}>
        {children}
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, picture]} pointerEvents="none">
        <StillPicture picture={slide?.picture ?? 0} style={styles.fill} />
      </Animated.View>
    </StillSource>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: "hidden" },
  fill: { flex: 1 },
});
