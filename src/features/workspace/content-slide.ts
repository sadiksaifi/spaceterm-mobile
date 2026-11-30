import { createContext, use, type RefObject } from "react";
import type { SharedValue } from "react-native-reanimated";

import type { StillSourceRef } from "@/modules/still";

import type { SlideDirection } from "./slide";

export type Size = { width: number; height: number };
/** A slide under way: the picture of what showed, which leaves as the content comes in. */
export type Slide = { picture: number; direction: SlideDirection; size: Size };

export type ContentSlide = {
  /**
   * Runs `apply`, which changes what the content shows, and slides the new content in `direction`
   * over a picture of what showed. With no direction, or nothing to take a picture of, it only
   * runs `apply`.
   */
  move: (direction: SlideDirection | null, apply: () => void) => void;
  /**
   * Runs `replace`, which replaces this Workspace with another, and has the next Workspace slide
   * its content in `direction` over a picture of this one's. `replace` returns whether it did.
   */
  leave: (direction: SlideDirection | null, replace: () => boolean) => void;
};

/** What the stage between the header and the bar draws a slide with. */
export type StageState = {
  source: RefObject<StillSourceRef | null>;
  slide: Slide | null;
  /** Where the next content starts, and its share of the way in, 0 to 1. */
  offset: SharedValue<{ x: number; y: number }>;
  progress: SharedValue<number>;
  /** Whether the picture shows, 1 or 0. */
  cover: SharedValue<number>;
  size: RefObject<Size | null>;
  onEnd: () => void;
};

/** Without a provider, a switch only happens. */
export const SlideContext = createContext<{ slide: ContentSlide; stage: StageState | null }>({
  slide: { move: (_direction, apply) => apply(), leave: (_direction, replace) => void replace() },
  stage: null,
});

/** How a Workspace's content moves to another Tab or Workspace. */
export function useContentSlide(): ContentSlide {
  return use(SlideContext).slide;
}

/** Whether the content is sliding now, over a picture of what showed. */
export function useSliding(): boolean {
  return (use(SlideContext).stage?.slide ?? null) !== null;
}
