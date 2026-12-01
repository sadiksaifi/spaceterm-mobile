import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View, type ColorValue, type LayoutChangeEvent } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { StillLayer, StillPicture, StillSource, type StillSourceRef } from "@/modules/still";

import {
  SlideContext,
  type ContentSlide,
  type Layer,
  type LayerValues,
  type Rect,
  type Shrink,
  type Size,
  type Between,
  type Slide,
  type SlideMotion,
  type StageState,
  type SwipedScreen,
  type TileFit,
  type ViewHandle,
} from "./content-slide";
import { HeaderInset } from "./frame-model";
import { slideStart, type SlideDirection } from "./slide";
import {
  gripped,
  shownTile,
  shrinkFrame,
  SHRINK_DIM,
  swipeCommits,
  swipeHold,
  UNHELD,
} from "./zoom-out";

/** A Tab switch slides across the width, quicker than a Workspace switch slides down the height. */
const TAB_SLIDE = 260;
const WORKSPACE_SLIDE = 380;
const FROM_REST = Easing.inOut(Easing.cubic);
/**
 * A slide turned around starts at speed, from where it is. From rest, the curve above moves the
 * content by less than a hundredth of its way in its first 35 ms, which after a slide cut short
 * reads as the content stopping.
 */
const TURNED = Easing.bezier(0.3, 0.15, 0.25, 1);
/** A slide turned around near either end of its way still takes this long. */
const TURN_AT_LEAST = 120;
/**
 * The system's zoom out, measured on iOS 26: a critically damped spring of about 25 rad/s, at rest
 * in about 0.3 s. The tile's Close button then fades in over the picture's last place.
 */
const SHRINK = { stiffness: 625, damping: 50, mass: 1, overshootClamping: true };
const SHRINK_FADE = { duration: 120 };
/** A zoom out with no tile to shrink into fades. */
const FADE = { duration: 200 };
/**
 * How long a swiped picture takes to come under the finger. The swipe has moved by the time its
 * picture can follow, and the picture would jump there.
 */
const GRIP = { duration: 120, easing: Easing.out(Easing.cubic) };

/** A layer's picture at rest: whole, in its place. */
function useLayer(): LayerValues {
  return {
    offset: useSharedValue(ZERO),
    progress: useSharedValue(0),
    fade: useSharedValue(1),
    shape: useSharedValue<Shrink | null>(null),
    hold: useSharedValue(UNHELD),
    grip: useSharedValue(1),
    owner: useSharedValue(0),
  };
}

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
  const layers = [useLayer(), useLayer()] as const;
  const active = useSharedValue<Layer>(0);
  /**
   * The layer whose picture has left its place with a move, until it is back at rest. A picture is
   * taken into the other layer, which is at rest or on its way there: natively the new picture
   * shows whole and in place, and the old one goes, in one frame, whatever the old move was doing.
   * A picture put into a moving layer would show through that move's offset or clip until the
   * values of the new move reached the views, a frame or more later.
   */
  const moved = useRef<Layer | null>(null);
  /** Each layer back at rest on screen, for the picture taken into it next. */
  const rested = useRef<[Promise<void>, Promise<void>]>([NOW, NOW]);
  /** Puts `layer`, its picture gone, back at rest. Two frames on, its views have followed. */
  const rest = (layer: Layer) => {
    const { offset, progress, fade, shape, hold, grip, owner } = layers[layer];
    rested.current[layer] = new Promise<void>((done) =>
      scheduleOnUI(() => {
        "worklet";
        owner.value = 0;
        cancelAnimation(progress);
        cancelAnimation(fade);
        cancelAnimation(grip);
        offset.value = ZERO;
        progress.value = 0;
        fade.value = 1;
        shape.value = null;
        hold.value = UNHELD;
        grip.value = 1;
        requestAnimationFrame(() => requestAnimationFrame(() => scheduleOnRN(done)));
      }),
    );
  };

  /**
   * The move that took the picture now up, or `null` with none up. A later move's picture takes an
   * earlier one's place, so a move that waits may start over a picture a later move took.
   */
  const pictured = useRef<number | null>(null);
  /**
   * Takes a picture of what shows for `move`, and gives the layer it is in and the size it shows
   * at.
   */
  const take = async (move: number) => {
    const shown = size.current;
    if (source.current === null || shown === null) return null;
    const layer: Layer = moved.current === 0 ? 1 : 0;
    try {
      await rested.current[layer];
      await source.current.take(layer, running.current !== null);
      pictured.current = move;
      return { layer, size: shown };
    } catch {
      // Nothing was copied, so no picture changed: the move happens with nothing over it.
      return null;
    }
  };
  const clear = () => source.current?.clear().catch(() => {}) ?? Promise.resolve();
  /**
   * Resolves once React has put on screen what was asked of it before the call, and two frames
   * have passed: content changed just before is in its views by then, and drawn.
   */
  const [beat, setBeat] = useState(0);
  const beats = useRef(0);
  const [onBeat] = useState(() => new Map<number, () => void>());
  useEffect(() => {
    for (const [each, done] of onBeat) {
      if (each > beat) continue;
      onBeat.delete(each);
      requestAnimationFrame(() => requestAnimationFrame(done));
    }
  }, [beat, onBeat]);
  const contentDrawn = () =>
    new Promise<void>((done) => {
      const next = (beats.current += 1);
      onBeat.set(next, done);
      setBeat(next);
    });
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
  /**
   * What waits for the motion under way to end. A picture is taken with no motion under way: the
   * content a move puts in is mounted on the thread that draws the motion, which would stand
   * still for as long, part of its way.
   */
  const [resting] = useState(() => new Set<() => void>());
  const atRest = () =>
    running.current === null ? NOW : new Promise<void>((done) => resting.add(done));
  const cameToRest = () => {
    const all = [...resting];
    resting.clear();
    all.forEach((each) => each());
  };
  /**
   * The slide under way between two contents the session named, and whether it has turned back
   * toward the one it left. `landing` is what the move that turned it back waits on: `true` once
   * the picture is back in its place, `false` as another move takes the motion.
   */
  const sliding = useRef<
    ({ layer: Layer; direction: SlideDirection; size: Size; back: boolean } & Between) | null
  >(null);
  const landing = useRef<((home: boolean) => void) | null>(null);
  const land = (home: boolean) => {
    const done = landing.current;
    landing.current = null;
    done?.(home);
  };
  /**
   * What a zoom out waits for before it uncovers the canvas: the canvas's screen back on top,
   * counted, and the tile it shrinks into drawn, as the view that said so. It stops waiting as a
   * later move is asked, which takes its own picture. A zoom out by a swipe holds the Pane screen
   * over the canvas until it is let go, so it counts the canvas's screen starting back instead.
   */
  const shows = useRef(0);
  const comings = useRef(0);
  const [drawn] = useState(() => new Map<string, { view: ViewHandle | undefined; tile: string }>());
  const [told] = useState(() => new Set<() => void>());
  const tell = () => [...told].forEach((each) => each());
  const canvasShown = () => {
    shows.current += 1;
    tell();
  };
  const canvasComing = () => {
    comings.current += 1;
    tell();
  };
  const tileDrawn = (pane: string, tile: string, shown: boolean) => {
    if (shown) drawn.set(pane, { view: tiles.get(pane), tile });
    // A tile that took this one's place has said it shows already.
    else if (drawn.get(pane)?.tile === tile) drawn.delete(pane);
    tell();
  };
  /** A new move: its number, and what it calls once it has changed the content, or will not. */
  const ask = () => {
    const move = (asked.current += 1);
    let decide = () => {};
    deciding.set(move, new Promise<void>((done) => (decide = done)));
    waiting.add(move);
    tell();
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
  // The picture, out of sight where the move left it, goes before its layer comes back to rest.
  const end = () => {
    tellMoving();
    void clear().then(() => {
      if (running.current !== null || waiting.size > 0) return;
      pictured.current = null;
      sliding.current = null;
      if (moved.current !== null) rest(moved.current);
      moved.current = null;
      setSlide(null);
    });
  };
  /**
   * `move` waits no more and starts nothing. A move that still waits keeps the picture up: it
   * starts over that one, or takes its own over it. With none waiting, the picture up goes unless
   * the move under way left it there: that move goes on without a picture, as this one took its
   * place.
   */
  const settle = (move: number) => {
    waiting.delete(move);
    if (waiting.size > 0) return;
    if (running.current === null) return end();
    if (pictured.current === null || pictured.current === running.current) return;
    pictured.current = null;
    void clear();
  };
  /**
   * Ends the move under way at once, as the content changed with no picture over it: its picture
   * and its motion show what is no longer there, and the content would stay out of touch until
   * that motion's end.
   */
  const retire = () => {
    if (running.current === null) return;
    tellMoving();
    running.current = null;
    pictured.current = null;
    sliding.current = null;
    void clear();
    if (moved.current !== null) rest(moved.current);
    moved.current = null;
    land(false);
    cameToRest();
  };
  /**
   * What a zoom out calls as its picture starts to move, kept until the stage says its motion has
   * started on screen, some frames after `start`, or until another move takes its place.
   */
  const moving = useRef<{ move: number; tell: () => void } | null>(null);
  const tellMoving = (move?: number) => {
    const now = moving.current;
    if (now === null || (move !== undefined && now.move !== move)) return;
    moving.current = null;
    now.tell();
  };
  /** Starts `next`, the move `move` asked for, over its picture in `layer`, which is at rest. */
  const start = (move: number, layer: Layer, next: SlideMotion, onMoving?: () => void) => {
    waiting.delete(move);
    tellMoving();
    if (onMoving !== undefined) moving.current = { move, tell: onMoving };
    // The picture up is this move's from here on, whichever move took it.
    pictured.current = move;
    // The layer of the move before lost its picture as this one was taken.
    if (moved.current !== null && moved.current !== layer) rest(moved.current);
    moved.current = layer;
    const { offset, owner } = layers[layer];
    const from = next.kind === "slide" ? slideStart(next.direction, next.size) : ZERO;
    // In the order asked, after the rest above: the content moves with this layer from here on.
    scheduleOnUI(() => {
      "worklet";
      offset.value = from;
      owner.value = move;
      active.value = layer;
    });
    running.current = move;
    sliding.current = null;
    setSlide({ ...next, move, layer });
  };
  /**
   * Turns the slide under way around for `move`: back toward the content it left, whose picture
   * comes back into its place, or on again toward the content it brought in. Nothing is copied
   * and no content changes, so the motion goes on from where it is.
   */
  const turn = (move: number, back: boolean) => {
    const now = sliding.current;
    if (now === null) return;
    land(false);
    tellMoving();
    sliding.current = { ...now, back };
    pictured.current = move;
    running.current = move;
    const { owner } = layers[now.layer];
    scheduleOnUI(() => {
      "worklet";
      owner.value = move;
    });
    const { direction, size, layer } = now;
    setSlide({ kind: "slide", direction, size, heading: back ? "back" : "on", move, layer });
  };
  /**
   * A slide turned back shows the content it left, which is not the content yet. What is asked
   * meanwhile is asked of the content as it is, so the slide turns on toward it again for `move`,
   * and the move that turned it back stays unrun. Says whether it did.
   */
  const onAgain = (move: number) => {
    if (sliding.current?.back !== true || running.current === null) return false;
    turn(move, false);
    return true;
  };

  /**
   * Whether the canvas `came`, with the tile of `pane` drawn, before a move asked after `move`
   * took the stage or the wait ran out.
   */
  const untilCanvasReady = (move: number, pane: string, came: () => boolean) =>
    new Promise<boolean>((done) => {
      const ready = () => {
        const tile = tiles.get(pane);
        return came() && tile !== undefined && drawn.get(pane)?.view === tile;
      };
      if (ready()) return done(true);
      const finish = (met: boolean) => {
        clearTimeout(timer);
        told.delete(check);
        done(met);
      };
      const check = () => {
        if (overtaken(move)) finish(false);
        else if (ready()) finish(true);
      };
      const timer = setTimeout(() => finish(false), READY_WAIT);
      told.add(check);
    });

  /** Where the tile of `pane` is in the content, or `null` with none laid out. */
  const placeOf = (pane: string) => {
    const tile = tiles.get(pane);
    return tile === undefined ? Promise.resolve(null) : measureFrom(content.current, tile);
  };
  /** What takes a swiped Pane screen's picture back whole, once the picture is there. */
  const backing = useRef<{ move: number; done: () => Promise<void> } | null>(null);
  /** The swiped zoom out of `move` goes on as `swipe`, from where its picture is. */
  const letGo = (move: number, swipe: "out" | "back") =>
    setSlide((now) =>
      now !== null && now.move === move && now.kind === "shrink" ? { ...now, swipe } : now,
    );
  const swipeOut = (
    pane: string,
    fit: TileFit,
    at: { x: number; y: number },
    screen: SwipedScreen,
  ) => {
    const { move, decided } = ask();
    // The finger as last told, and the layer whose picture follows it, once one does.
    let finger = { dx: 0, dy: 0 };
    let following: { layer: Layer; size: Size } | null = null;
    const follow = () => {
      if (following === null) return;
      layers[following.layer].hold.value = swipeHold(at, finger, following.size);
    };
    // Whether the swipe zooms out, once it is let go.
    let lifted: boolean | null = null;
    let lift = (_zooms: boolean) => {};
    const end = new Promise<boolean>((done) => (lift = done));
    /**
     * The swipe moves nothing: let go far enough, it zooms out as Zoom Out does. A move asked
     * since the swipe began, as a Tab switch, has taken the Pane screen's place or will: the swipe
     * then comes to nothing, and what shows in its place stays.
     */
    const plain = () => {
      decided(false);
      settle(move);
      void end.then((zooms) => {
        if (zooms && asked.current === move) screen.zoomOut();
      });
    };
    /** The Pane screen shows again as it was, and the swipe comes to nothing. */
    const back = async () => {
      await screen.release(false);
      settle(move);
    };
    onAgain(move);
    void atRest().then(async () => {
      // A swipe let go this soon, a flick, has nothing under its picture to follow it over yet.
      const taken = lifted === null ? await take(move) : null;
      const applies = taken !== null && (await mayApply(move));
      if (taken === null || !applies || lifted !== null) return plain();
      const before = comings.current;
      if (!(await screen.hold())) return plain();
      decided(true);
      // The canvas is put in the window under the Pane screen, which is hidden, and its tiles are
      // drawn. The picture stays whole over all of that. From here the screen is held: every way
      // on lets it go.
      const ready = await untilCanvasReady(move, pane, () => comings.current > before);
      let tile = ready ? await placeOf(pane) : null;
      for (let tries = 0; ready && tile === null && tries < PLACE_TRIES; tries += 1) {
        await nextFrame();
        if (overtaken(move)) break;
        tile = await placeOf(pane);
      }
      // A move asked meanwhile has taken its own picture over this one, and takes the screen.
      if (overtaken(move) || lifted === false) return back();
      const target = shownTile(tile, taken.size);
      const shrink = { kind: "shrink", size: taken.size, tile: target, fit } as const;
      // Let go already, or with no tile on screen to follow the finger over: the picture stays
      // whole until the swipe's end, then leaves as Zoom Out's does.
      if (lifted === true || target === null) {
        if (!(await end) || overtaken(move)) return back();
        void screen.release(true);
        return start(move, taken.layer, shrink, screen.moved);
      }
      following = { layer: taken.layer, size: taken.size };
      follow();
      start(move, taken.layer, { ...shrink, swipe: "hold" }, screen.moved);
      const zooms = await end;
      following = null;
      // A move that changed the content with no picture over it ended this one's motion.
      if (running.current !== move) {
        screen.back();
        return void screen.release(false);
      }
      if (zooms) {
        void screen.release(true);
        return letGo(move, "out");
      }
      screen.back();
      backing.current = { move, done: () => screen.release(false) };
      letGo(move, "back");
    });
    return {
      drag: (moved: { dx: number; dy: number }) => {
        finger = moved;
        follow();
      },
      end: (last: { dx: number; vx: number } | null) => {
        if (lifted !== null) return;
        lifted = last !== null && swipeCommits(last, size.current?.width ?? 0);
        lift(lifted);
      },
    };
  };

  const value = {
    slide: {
      move: (direction, apply, between, onMoving) => {
        const { move, decided } = ask();
        const now = sliding.current;
        const wayBack =
          direction !== null &&
          between !== undefined &&
          now !== null &&
          running.current !== null &&
          between.from === now.to &&
          between.to === now.from;
        // Asked again of a slide on its way back: the move that turned it does the rest.
        if (wayBack && now.back) {
          decided(false);
          settle(move);
          return;
        }
        if (wayBack) {
          // Back to the content the slide under way is leaving: the slide turns around at once.
          // The content changes once the picture is back in its place, under it, and the picture
          // goes once that content is drawn. The move waits meanwhile, so the picture stays.
          turn(move, true);
          void new Promise<boolean>((done) => (landing.current = done)).then(async (home) => {
            // The content, out of sight where the slide left it, comes back under the picture.
            if (home) rest(now.layer);
            const changed = home && (await mayApply(move)) && apply() !== false;
            decided(changed);
            if (changed) onMoving?.();
            if (changed) await contentDrawn();
            if (home) await rested.current[now.layer];
            settle(move);
          });
          return;
        }
        if (direction !== null) onAgain(move);
        void (async () => {
          if (direction !== null) await atRest();
          // The picture shows before `apply` changes the content, natively, so no frame shows the
          // change before the picture covers it. A move a later one has left unrun takes none.
          const taken = direction === null || applied.current > move ? null : await take(move);
          const changed = (await mayApply(move)) && apply() !== false;
          decided(changed);
          if (changed && direction !== null && taken !== null && !overtaken(move)) {
            const { layer, size: shown } = taken;
            start(move, layer, { kind: "slide", direction, size: shown }, onMoving);
            if (between !== undefined) {
              sliding.current = { ...between, layer, direction, size: shown, back: false };
            }
            return;
          }
          if (changed) onMoving?.();
          if (changed && taken === null) retire();
          settle(move);
        })();
      },
      keep: () => {
        const { move, decided } = ask();
        // Decided at once, as a move that changed the content: every move still to decide stays
        // unrun. The move under way shows what the content is, so it is not retired.
        decided(true);
        // A slide turned back has yet to change the content, which stays: it turns on again.
        if (onAgain(move)) waiting.delete(move);
        else settle(move);
      },
      zoomOut: (pane, fit, apply, onMoved) => {
        const { move, decided } = ask();
        const place = () => placeOf(pane);
        /** The zoom out comes to nothing: another move has the stage, or nothing covers it. */
        const leave = () => {
          onMoved?.();
          settle(move);
        };
        onAgain(move);
        void atRest()
          .then(() => take(move))
          .then(async (taken) => {
            // A later move that changed the content has taken the Pane screen's place already.
            const applies = await mayApply(move);
            const before = shows.current;
            if (applies) apply(taken !== null);
            decided(applies);
            if (applies && taken === null) retire();
            if (!applies || taken === null) return leave();
            // The Pane screen goes at once, natively, a few frames from now. The canvas under it is
            // then put in the window and its tiles drawn. The picture stays whole over all of that.
            const ready = await untilCanvasReady(move, pane, () => shows.current > before);
            // A move asked meanwhile has taken its own picture over this one, and owns the stage.
            if (overtaken(move)) return leave();
            // The tile is measured where the canvas shows it. A canvas that did not say in time
            // that it shows its tile is uncovered by a fade, which aims at nothing.
            let tile = ready ? await place() : null;
            for (let tries = 0; ready && tile === null && tries < PLACE_TRIES; tries += 1) {
              await nextFrame();
              if (overtaken(move)) return leave();
              tile = await place();
            }
            if (overtaken(move)) return leave();
            const target = shownTile(tile, taken.size);
            start(
              move,
              taken.layer,
              { kind: "shrink", size: taken.size, tile: target, fit },
              onMoved,
            );
          });
      },
      swipeOut,
    } satisfies ContentSlide,
    stage: {
      source,
      content,
      slide,
      layers,
      active,
      size,
      onStart: tellMoving,
      onEnd: (move: number) => {
        // A move started since has cancelled this one's motion, which may still report its end.
        if (move !== running.current) return;
        running.current = null;
        cameToRest();
        // A slide turned back is in its place: the move that turned it goes on from there.
        if (landing.current !== null) return land(true);
        // A move asked since has its picture up, or soon, and ends what is left.
        if (waiting.size === 0) end();
      },
      onBack: (move: number) => {
        if (move !== running.current) return;
        const done = backing.current?.move === move ? backing.current.done : null;
        backing.current = null;
        // The Pane screen shows again under its picture, whole in its place, which then goes.
        void (done?.() ?? NOW).then(() => {
          if (move !== running.current) return;
          running.current = null;
          cameToRest();
          if (waiting.size === 0) end();
        });
      },
    },
    tiles,
    canvasShown,
    canvasComing,
    tileDrawn,
  };
  return <SlideContext value={value}>{children}</SlideContext>;
}

const ZERO = { x: 0, y: 0 };
const NOW = Promise.resolve();
/** Frames a zoom out waits for its drawn tile's place, under its picture, before it fades instead. */
const PLACE_TRIES = 6;
/**
 * How long a zoom out waits for the canvas to say it shows, with its tile drawn. Both come within
 * a few frames; past this the zoom out fades instead.
 */
const READY_WAIT = 300;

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
 * takes no touch while it moves. `page` is a Pane screen's background, which shows around a
 * picture of that screen where it shrinks to less than its tile. `under` is the background of the
 * content under the header, which shows there while a slide is cut off at the header's edge.
 */
export function SlideStage({
  children,
  page,
  under,
}: {
  children: ReactNode;
  page?: string;
  under?: ColorValue;
}) {
  const { stage } = use(SlideContext);
  if (stage === null) return children;
  return (
    <Stage stage={stage} page={page ?? "transparent"} under={under ?? "transparent"}>
      {children}
    </Stage>
  );
}

function Stage({
  stage,
  page,
  under,
  children,
}: {
  stage: StageState;
  page: string;
  under: ColorValue;
  children: ReactNode;
}) {
  const { slide, layers, active, onStart, onEnd, onBack } = stage;
  const header = use(HeaderInset);
  const [bounds, setBounds] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    if (slide === null) return;
    const { move } = slide;
    const { progress, fade, shape, grip, owner } = layers[slide.layer];
    const swipe = slide.kind === "shrink" ? slide.swipe : undefined;
    const shrink: Shrink | null =
      slide.kind === "shrink" && slide.tile !== null
        ? { size: slide.size, tile: slide.tile, ...slide.fit }
        : null;
    const motion =
      slide.kind === "shrink"
        ? null
        : {
            duration:
              slide.direction === "left" || slide.direction === "right"
                ? TAB_SLIDE
                : WORKSPACE_SLIDE,
            easing: FROM_REST,
          };
    const heading = slide.kind === "slide" ? slide.heading : undefined;
    const done = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(onEnd, move);
    };
    // The next content mounts in the frame after this one, and draws a frame or two late; the
    // picture covers it until then. The motion starts on the UI thread, two of its frames on: a
    // start sent from here could come before that work and lose its first frames to it, so the
    // move would show from part of its way.
    scheduleOnUI(() => {
      "worklet";
      // A move asked since has put this layer back at rest.
      if (owner.value !== move) return;
      // A slide turned around goes on from where it is, with no frame between.
      if (heading !== undefined && motion !== null) {
        const target = heading === "back" ? 0 : 1;
        const duration = Math.max(
          TURN_AT_LEAST,
          motion.duration * Math.abs(target - progress.value),
        );
        progress.value = withTiming(target, { duration, easing: TURNED }, done);
        return;
      }
      // A swipe let go: its picture goes on from where the finger left it, into the tile as a
      // zoom out's does, or back whole to its place.
      if (swipe === "out") {
        progress.value = withSpring(1, SHRINK, (finished) => {
          if (finished) fade.value = withTiming(0, SHRINK_FADE, done);
        });
        return;
      }
      if (swipe === "back") {
        grip.value = withSpring(0, SHRINK, (finished) => {
          if (finished) scheduleOnRN(onBack, move);
        });
        return;
      }
      // A swiped picture has the canvas drawn under it already. It comes under the finger at
      // once, from its own place, and what lets it go finds it on its way.
      if (swipe === "hold") {
        grip.value = 0;
        shape.value = shrink;
        grip.value = withTiming(1, GRIP);
        scheduleOnRN(onStart, move);
        return;
      }
      shape.value = shrink;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (owner.value !== move) return;
          scheduleOnRN(onStart, move);
          if (motion !== null) {
            progress.value = withTiming(1, motion, done);
          } else if (shrink === null) {
            fade.value = withTiming(0, FADE, done);
          } else {
            progress.value = withSpring(1, SHRINK, (finished) => {
              if (finished) fade.value = withTiming(0, SHRINK_FADE, done);
            });
          }
        }),
      );
    });
    // A move starts once, as its picture shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide]);
  const content = useAnimatedStyle(() => {
    const { offset, progress } = layers[active.value];
    const left = 1 - progress.value;
    return {
      transform: [{ translateX: offset.value.x * left }, { translateY: offset.value.y * left }],
    };
  });
  const onLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    const { width, height } = nativeEvent.layout;
    stage.size.current = { width, height };
    setBounds({ width, height });
  };
  // A Workspace switch moves the content up or down, and on iOS the stage runs under the header's
  // glass: what moves is cut off at the header's lower edge, so no text passes through the title
  // and the status bar. The content's own background stays behind the header meanwhile, as at
  // rest, where the content reaches under it.
  const vertical =
    slide?.kind === "slide" && (slide.direction === "up" || slide.direction === "down");
  const top = vertical ? header : 0;
  // The source takes the picture and shows it at once in a picture view inside it, over the
  // content, before the content changes. The picture stays where the move leaves it, out of
  // sight or faded, until it is cleared.
  return (
    <StillSource ref={stage.source} style={styles.stage} onLayout={onLayout} collapsable={false}>
      {vertical && <View style={[styles.above, { height: top, backgroundColor: under }]} />}
      <View style={[styles.window, { top }]} collapsable={false}>
        <View style={[styles.whole, { top: -top }]} collapsable={false}>
          <Animated.View
            ref={stage.content}
            style={[styles.fill, content]}
            pointerEvents={slide ? "none" : "auto"}
          >
            {children}
          </Animated.View>
          <Picture values={layers[0]} bounds={bounds} fill={page} />
          <Picture values={layers[1]} bounds={bounds} fill={page} />
        </View>
      </View>
    </StillSource>
  );
}

/**
 * One layer's picture, over the content: whole, sliding away, or shrinking into a tile over the
 * dimmed canvas. A shrinking picture can be smaller than the part that shows, which is `fill`,
 * the page's own background, behind it.
 */
function Picture({ values, bounds, fill }: { values: LayerValues; bounds: Size; fill: string }) {
  const { offset, progress, fade, shape, hold, grip } = values;
  // A swiped picture dims the canvas as it comes under the finger, and no more as it goes back.
  const dim = useAnimatedStyle(() => ({
    opacity: shape.value === null ? 0 : SHRINK_DIM * (1 - progress.value) * grip.value,
  }));
  const clip = useAnimatedStyle(() => {
    if (shape.value === null) {
      return {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        borderRadius: 0,
        opacity: fade.value,
        backgroundColor: "transparent",
      };
    }
    const held = gripped(hold.value, grip.value);
    const { clip: rect, radius } = shrinkFrame(shape.value, progress.value, held);
    const { width, height } = shape.value.size;
    return {
      left: rect.x,
      top: rect.y,
      right: width - rect.x - rect.width,
      bottom: height - rect.y - rect.height,
      borderRadius: radius,
      opacity: fade.value,
      backgroundColor: fill,
    };
  });
  const picture = useAnimatedStyle(() => {
    if (shape.value === null) {
      return {
        transform: [
          { translateX: -offset.value.x * progress.value },
          { translateY: -offset.value.y * progress.value },
          { scale: 1 },
        ],
      };
    }
    const held = gripped(hold.value, grip.value);
    const { clip: rect, picture: place } = shrinkFrame(shape.value, progress.value, held);
    const { width, height } = shape.value.size;
    // A scale is about the view's center: the shift puts its top-left corner at `place`.
    const shift = (1 - place.scale) / 2;
    return {
      transform: [
        { translateX: place.x - rect.x - shift * width },
        { translateY: place.y - rect.y - shift * height },
        { scale: place.scale },
      ],
    };
  });
  // The native layer shows only while its picture has one. A picture taken into the other layer
  // takes this one's place in the same frame, the dim and the fill of a shrink cut short too,
  // before a frame can show them over it.
  return (
    <StillLayer style={StyleSheet.absoluteFill} pointerEvents="none" collapsable={false}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.dim, dim]} pointerEvents="none" />
      <Animated.View style={[styles.clip, clip]} pointerEvents="none">
        <Animated.View style={[styles.picture, bounds, picture]}>
          <StillPicture style={styles.fill} />
        </Animated.View>
      </Animated.View>
    </StillLayer>
  );
}

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: "hidden" },
  window: { position: "absolute", left: 0, right: 0, bottom: 0, overflow: "hidden" },
  whole: { position: "absolute", left: 0, right: 0, bottom: 0 },
  fill: { flex: 1 },
  dim: { backgroundColor: "black" },
  clip: { position: "absolute", overflow: "hidden" },
  above: { position: "absolute", left: 0, right: 0, top: 0 },
  picture: { position: "absolute", left: 0, top: 0 },
});
