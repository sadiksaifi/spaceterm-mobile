import { createContext, use, useId, type ComponentRef, type RefObject } from "react";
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
 * `move` is the move that asked for it, which its end reports, and `layer` the layer its picture
 * is in.
 */
export type Slide = { move: number; layer: Layer } & SlideMotion;
export type SlideMotion =
  | {
      kind: "slide";
      direction: SlideDirection;
      size: Size;
      /**
       * Set as a slide under way turns around: `back` to where it came from, `on` to where it was
       * going. It goes on from where it is. A slide from rest has none.
       */
      heading?: "back" | "on";
    }
  | {
      kind: "shrink";
      size: Size;
      tile: Rect | null;
      fit: TileFit;
      /**
       * Set for a zoom out by a swipe: `hold` while the picture follows the finger, then `out` as
       * it shrinks into the tile from where it was let go, or `back` as it goes back whole.
       */
      swipe?: "hold" | "out" | "back";
    };

/**
 * The stage has two picture layers, so a move asked while another is under way takes its picture
 * into the layer at rest, whole and in place, rather than into the one that is moving.
 */
export type Layer = 0 | 1;

/** A page shrinking into its tile: see `shrinkFrame`. */
export type Shrink = { size: Size; tile: Rect } & TileFit;

/**
 * Where a swipe holds a Pane screen's page in the stage: its top-left corner, and its size against
 * its own. See `swipeHold`.
 */
export type Hold = { x: number; y: number; scale: number };

/** Where a layer's picture is on its move. At rest: no offset, no progress, whole, no shape. */
export type LayerValues = {
  /** Where the next content starts, which the picture leaves by as far. */
  offset: SharedValue<{ x: number; y: number }>;
  /** The move's share of its way, 0 to 1. */
  progress: SharedValue<number>;
  /** How much of the picture shows, 1 to 0, as it fades at the end of a zoom out. */
  fade: SharedValue<number>;
  shape: SharedValue<Shrink | null>;
  /** Where a swipe holds the page it shrinks. At rest: the page's own place. */
  hold: SharedValue<Hold>;
  /**
   * How much of `hold` the page has taken, 0 to 1: it eases in as the picture starts after the
   * finger, and back out as a swipe is let go short. At rest 1, with nothing held.
   */
  grip: SharedValue<number>;
  /** The move this layer's motion belongs to, 0 at rest: a move taken over starts none. */
  owner: SharedValue<number>;
};

/** What a move changes the content from and to, by which a later move is known as its way back. */
export type Between = { from: string; to: string };

export type ContentSlide = {
  /**
   * Runs `apply`, which changes what the content shows, and slides the new content in `direction`
   * over a picture of what showed. With no direction, nothing to take a picture of, or `apply`
   * returning `false` as it changed nothing, the content stays where it is. A move asked after
   * this one that changed the content first leaves `apply` unrun, as it would undo that change.
   *
   * A move asked while another's motion is under way waits for that motion's end, so no picture is
   * taken and no content mounts under a motion. The one exception is the way back of the slide
   * under way, known by `between`: that slide turns around at once and `apply` runs as it lands.
   *
   * `onMoving` is told once a change `apply` made shows: as the slide starts on screen, some
   * frames after `apply`, or at once with no slide.
   */
  move: (
    direction: SlideDirection | null,
    apply: () => boolean | void,
    between?: Between,
    onMoving?: () => void,
  ) => void;
  /**
   * Keeps the content as it is: a move asked before this one that has yet to change the content
   * leaves its `apply` unrun, and its picture goes. A move under way goes on.
   */
  keep: () => void;
  /**
   * Runs `apply`, which takes the Pane screen of `pane` away at once, and shrinks a picture of it
   * into the Pane's tile, as the system zooms a Pane screen back into the tile it came from. The
   * picture stays whole until the canvas says it shows, by `useCanvasShown`, and the tile says it
   * is drawn, by `useTileDrawn`. Without both in time, the picture fades instead. `apply` learns
   * whether the picture covers the screen's leaving. As with `move`, a later move that changed the
   * content first leaves `apply` unrun. `moved` is called once, as the picture starts to move on
   * screen or the zoom out comes to nothing.
   */
  zoomOut: (
    pane: string,
    fit: TileFit,
    apply: (covered: boolean) => void,
    moved?: () => void,
  ) => void;
  /**
   * Zooms the Pane screen of `pane` out by a swipe that landed at `start` in the stage: a picture
   * of the screen follows the finger over the canvas, then shrinks into the Pane's tile as
   * `zoomOut` shrinks it, or goes back whole when the swipe is let go short. The screen itself
   * stays until then, held by `screen`. A swipe let go before its picture follows the finger, or
   * one with nothing to follow it over, zooms out by `screen.zoomOut` instead, or does nothing.
   */
  swipeOut: (
    pane: string,
    fit: TileFit,
    start: { x: number; y: number },
    screen: SwipedScreen,
  ) => Swipe;
};

/** What a zoom out by a swipe asks of the Pane screen it takes away. */
export type SwipedScreen = {
  /**
   * Puts the canvas in the window under the screen and hides the screen, which its picture stands
   * for. Resolves whether it did.
   */
  hold: () => Promise<boolean>;
  /** Ends `hold`: the screen leaves at once, or shows again and stays. */
  release: (leaves: boolean) => Promise<void>;
  /** Zooms the screen out as Zoom Out does. */
  zoomOut: () => void;
  /** The picture starts to move on screen. */
  moved: () => void;
  /** The picture that moved starts back to its place: the screen stays, still held until there. */
  back: () => void;
};

/** A swipe under way, as `swipeOut` follows it. */
export type Swipe = {
  /** The finger is `dx` and `dy` points from where it landed. */
  drag: (moved: { dx: number; dy: number }) => void;
  /** The finger lifts, that far and moving right at `vx` points a second, or the touch is taken. */
  end: (lift: { dx: number; vx: number } | null) => void;
};

/** What the stage between the header and the bar draws a move with. */
export type StageState = {
  source: RefObject<StillSourceRef | null>;
  /** The content, whose place on the screen a tile's place is measured from. */
  content: RefObject<ViewHandle | null>;
  slide: Slide | null;
  layers: readonly [LayerValues, LayerValues];
  /** The layer the content moves with. */
  active: SharedValue<Layer>;
  size: RefObject<Size | null>;
  /** The motion of `move` has started on screen. */
  onStart: (move: number) => void;
  /** The slide of `move` has come to rest. */
  onEnd: (move: number) => void;
  /** The picture of `move`, a swipe let go short, is back whole in its place. */
  onBack: (move: number) => void;
};

/** Without a provider, a switch only happens. */
export const SlideContext = createContext<{
  slide: ContentSlide;
  stage: StageState | null;
  /** The tiles on the canvas, by Pane, that a Pane screen zooms out into. */
  tiles: Map<string, ViewHandle> | null;
  /** The canvas's screen has come back on top. */
  canvasShown: () => void;
  /** The canvas's screen starts back: it is in the window, under a Pane screen held over it too. */
  canvasComing: () => void;
  /**
   * The tile of the Pane `pane` that goes by `tile` shows on screen, as the system draws it, or
   * no longer does.
   */
  tileDrawn: (pane: string, tile: string, shows: boolean) => void;
}>({
  slide: {
    move: (_direction, apply, _between, onMoving) => {
      if (apply() !== false) onMoving?.();
    },
    keep: () => {},
    zoomOut: (_pane, _fit, apply, moved) => {
      apply(false);
      moved?.();
    },
    swipeOut: (_pane, _fit, _start, screen) => ({
      drag: () => {},
      end: (lift) => {
        if (lift !== null && lift.dx > 0) screen.zoomOut();
      },
    }),
  },
  stage: null,
  tiles: null,
  canvasShown: () => {},
  canvasComing: () => {},
  tileDrawn: () => {},
});

/** How a Workspace's content moves to another Tab or Workspace. */
export function useContentSlide(): ContentSlide {
  return use(SlideContext).slide;
}

/** Whether the content is moving now, over a picture of what showed. */
export function useSliding(): boolean {
  return (use(SlideContext).stage?.slide ?? null) !== null;
}

/** Whether a picture of a Pane screen is shrinking into its tile, or fading, over the canvas. */
export function useShrinking(): boolean {
  return use(SlideContext).stage?.slide?.kind === "shrink";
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

/**
 * What the tile of `pane` calls as the system puts what it shows on screen, with `true`, and takes
 * it off, with `false`: a canvas under a Pane screen is off screen, and its tiles are drawn again
 * as it comes back. A zoom out shrinks into a tile only while it shows.
 */
export function useTileDrawn(pane: string): (shows: boolean) => void {
  const { tileDrawn } = use(SlideContext);
  const tile = useId();
  return (shows) => tileDrawn(pane, tile, shows);
}

/**
 * What the canvas calls once its screen has come back on top from under a Pane screen. A zoom out
 * waits for it before it uncovers the canvas.
 */
export function useCanvasShown(): () => void {
  return use(SlideContext).canvasShown;
}

/**
 * What the canvas calls as its screen starts back from under a Pane screen. A zoom out by a swipe
 * waits for it: the canvas comes on top only once the swipe is let go.
 */
export function useCanvasComing(): () => void {
  return use(SlideContext).canvasComing;
}
