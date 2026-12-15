import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
  type RefObject,
} from "react";
import type { View } from "react-native";
import type { SharedValue } from "react-native-reanimated";

import type { StillSourceRef } from "@/modules/still";

import type { SlideDirection } from "./slide";

/** A view as its ref gives it. */
export type ViewHandle = ComponentRef<typeof View>;

export type Size = { width: number; height: number };
export type Rect = { x: number; y: number; width: number; height: number };

/**
 * The shell of a tile's card, where the stage draws it around a page that lands on the card: the
 * bar over the page with the Pane's `name` and Close in it, and the inset on its other sides, in
 * the shell's `color`.
 */
export type CardShell = {
  bar: number;
  inset: number;
  color: string;
  name: string;
  /** The line height the name is set at, where the platform sets one. */
  lineHeight?: number;
  closable: boolean;
  /** The colors of the name and of Close's glyph. */
  ink: { name: string; close: string };
};

/**
 * How a Pane screen's page meets its tile: the part of the page from `anchor`, its top-left corner,
 * `scale` times the tile's size, lands on the tile. With a `shell`, the tile is a card whose shell
 * the stage draws around the page as it lands.
 */
export type TileFit = { anchor: { x: number; y: number }; scale: number; shell?: CardShell };

/** A tile a Pane screen zooms out into: its snapshot's view, and how the page meets it now. */
export type ZoomTarget = { view: ViewHandle; fit: () => TileFit };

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
    };

/**
 * The stage has two picture layers, so a move asked while another is under way takes its picture
 * into the layer at rest, whole and in place, rather than into the one that is moving.
 */
export type Layer = 0 | 1;

/** A page shrinking into its tile: see `shrinkFrame`. */
export type Shrink = { size: Size; tile: Rect } & TileFit;

/** Where a layer's picture is on its move. At rest: no offset, no progress, whole, no shape. */
export type LayerValues = {
  /** Where the next content starts, which the picture leaves by as far. */
  offset: SharedValue<{ x: number; y: number }>;
  /** The move's share of its way, 0 to 1. */
  progress: SharedValue<number>;
  /** How much of the picture shows, 1 to 0, as it fades at the end of a zoom out. */
  fade: SharedValue<number>;
  shape: SharedValue<Shrink | null>;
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
   * is drawn, by `useTileDrawn`. The picture meets the tile as the tile says it does as it is
   * measured, or as `fit` says. Without both in time, the picture fades instead. `apply` learns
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
};

/** What the stage between the header and the bar draws a move with. */
export type StageState = {
  source: RefObject<StillSourceRef | null>;
  /** The content, whose place on the screen a tile's place is measured from. */
  content: RefObject<ViewHandle | null>;
  slide: Slide | null;
  /** Whether a picture covers the content before its move starts, which then takes no touch. */
  covered: boolean;
  layers: readonly [LayerValues, LayerValues];
  /** The layer the content moves with. */
  active: SharedValue<Layer>;
  size: RefObject<Size | null>;
  /** The motion of `move` has started on screen. */
  onStart: (move: number) => void;
  /** The slide of `move` has come to rest. */
  onEnd: (move: number) => void;
};

/** Without a provider, a switch only happens. */
export const SlideContext = createContext<{
  slide: ContentSlide;
  stage: StageState | null;
  /** The tiles on the canvas, by Pane, that a Pane screen zooms out into. */
  tiles: Map<string, ZoomTarget> | null;
  /** The canvas's screen has come back on top. */
  canvasShown: () => void;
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
  },
  stage: null,
  tiles: null,
  canvasShown: () => {},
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

/**
 * `value`, or while `held`, the value it had as it began to be held, once that was `ready`: a
 * hold that begins on a value not ready takes the first ready one. A tile holds its text's size
 * while its Pane's screen zooms in, is on top, and zooms or is swiped back out: a preview that
 * arrives meanwhile would draw the tile at another size than the page meets it at. Until its
 * first screen, a tile has no size of its own to hold.
 */
export function useHeldWhile<T>(value: T, held: boolean, ready = true): T {
  const [kept, setKept] = useState({ value, ready });
  const takes = !held || !kept.ready;
  if (takes && (!Object.is(kept.value, value) || kept.ready !== ready)) setKept({ value, ready });
  return held && kept.ready ? kept.value : value;
}

/**
 * Marks the view a Pane's screen zooms out into: its tile's snapshot, which the page meets as
 * `fit` says, as the tile draws its text. A zoom out reads both as it measures the tile.
 */
export function useZoomTarget(
  pane: string,
  fit: TileFit,
): (view: ViewHandle | null) => (() => void) | undefined {
  const tiles = use(SlideContext).tiles;
  const drawnFit = useRef(fit);
  useLayoutEffect(() => {
    drawnFit.current = fit;
  });
  return (view) => {
    if (tiles === null || view === null) return;
    const target = { view, fit: () => drawnFit.current };
    tiles.set(pane, target);
    return () => {
      if (tiles.get(pane) === target) tiles.delete(pane);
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
