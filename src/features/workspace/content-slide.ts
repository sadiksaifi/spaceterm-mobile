import { createContext, use, type ComponentRef, type RefObject } from "react";
import type { View } from "react-native";
import type { SharedValue } from "react-native-reanimated";

import type { StillSourceRef } from "@/modules/still";

import type { SlideDirection } from "./slide";

/** A view as its ref gives it. */
export type ViewHandle = ComponentRef<typeof View>;

export type Size = { width: number; height: number };
export type Rect = { x: number; y: number; width: number; height: number };

/**
 * How a Pane screen's page meets its tile: the part of the page from `anchor` down, `scale` times
 * the tile's size, lands on the tile.
 */
export type TileFit = { anchor: number; scale: number };

/**
 * A move under way, over a picture of what showed: a slide, which leaves as the content comes in,
 * or a Pane screen's zoom out, which shrinks into `tile` on the canvas, or fades with no tile.
 * `move` is the move that asked for it, which its end reports.
 */
export type Slide = { move: number } & SlideMotion;
export type SlideMotion =
  | { kind: "slide"; direction: SlideDirection; size: Size }
  | { kind: "shrink"; size: Size; tile: Rect | null; fit: TileFit };

export type ContentSlide = {
  /**
   * Runs `apply`, which changes what the content shows, and slides the new content in `direction`
   * over a picture of what showed. With no direction, nothing to take a picture of, or `apply`
   * returning `false` as it changed nothing, the content stays where it is. A move asked after
   * this one that changed the content first leaves `apply` unrun, as it would undo that change.
   */
  move: (direction: SlideDirection | null, apply: () => boolean | void) => void;
  /**
   * Runs `apply`, which takes the Pane screen of `pane` away at once, and shrinks a picture of it
   * into the Pane's tile, as the system zooms a Pane screen back into the tile it came from.
   * `apply` learns whether the picture covers the screen's leaving. As with `move`, a later move
   * that changed the content first leaves `apply` unrun.
   */
  zoomOut: (pane: string, fit: TileFit, apply: (covered: boolean) => void) => void;
};

/** What the stage between the header and the bar draws a move with. */
export type StageState = {
  source: RefObject<StillSourceRef | null>;
  /** The content, whose place on the screen a tile's place is measured from. */
  content: RefObject<ViewHandle | null>;
  slide: Slide | null;
  /** Where the next content starts, and its share of the way in, 0 to 1. */
  offset: SharedValue<{ x: number; y: number }>;
  progress: SharedValue<number>;
  size: RefObject<Size | null>;
  /** The slide of `move` has come to rest. */
  onEnd: (move: number) => void;
};

/** Without a provider, a switch only happens. */
export const SlideContext = createContext<{
  slide: ContentSlide;
  stage: StageState | null;
  /** The tiles on the canvas, by Pane, that a Pane screen zooms out into. */
  tiles: Map<string, ViewHandle> | null;
}>({
  slide: {
    move: (_direction, apply) => void apply(),
    zoomOut: (_pane, _fit, apply) => apply(false),
  },
  stage: null,
  tiles: null,
});

/** How a Workspace's content moves to another Tab or Workspace. */
export function useContentSlide(): ContentSlide {
  return use(SlideContext).slide;
}

/** Whether the content is moving now, over a picture of what showed. */
export function useSliding(): boolean {
  return (use(SlideContext).stage?.slide ?? null) !== null;
}

/** Marks the view a Pane's screen zooms out into: its tile's snapshot. */
export function useZoomTarget(pane: string): (view: ViewHandle | null) => (() => void) | undefined {
  const tiles = use(SlideContext).tiles;
  return (view) => {
    if (tiles === null || view === null) return;
    tiles.set(pane, view);
    return () => {
      if (tiles.get(pane) === view) tiles.delete(pane);
    };
  };
}
