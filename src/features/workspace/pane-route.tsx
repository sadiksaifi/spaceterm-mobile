import type { NativeStackNavigationOptions, NativeStackNavigationProp } from "expo-router";
import {
  useIsFocused,
  useLocalSearchParams,
  useNavigation,
  usePreventZoomTransitionDismissal,
  useRoute,
} from "expo-router";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import { useTransitionProgress } from "react-native-screens";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import type { EdgeSwipeEvent, EdgeSwipeRef } from "@/modules/edge-swipe";

import { useContentSlide, useSliding, type Swipe } from "./content-slide";
import { BarInset, HeaderInset } from "./frame-model";
import PaneScreen from "./pane-screen";
import PaneSwipe from "./pane-swipe";
import CanvasScreen from "./screen";
import { useWorkspace, type PaneEnter } from "./session";
import { PANE_TEXT_SCALE, SNAPSHOT_TEXT, textBottom, TILE_TEXT } from "./snapshot";
import {
  EDGE_SWIPE,
  paneTransition,
  riseShows,
  swipeCommits,
  zoomOutWay,
  type PaneLeaving,
} from "./zoom-out";

type Params = { paneId: string; enter?: PaneEnter; leaving?: PaneLeaving };

/**
 * What the system's zoom takes as a dismissal on iOS: the swipe right from the left edge alone,
 * by the patched expo-router. Unpatched, the zoom leaves by a drag down, a pinch, or a swipe right
 * from anywhere on the screen.
 */
/**
 * How each platform draws a Pane's text on the whole page: on its screen, and as its Tab's `only`
 * Pane on the canvas.
 */
const PAGE =
  process.env.EXPO_OS === "ios"
    ? { text: TILE_TEXT, screen: PANE_TEXT_SCALE, only: PANE_TEXT_SCALE }
    : { text: SNAPSHOT_TEXT, screen: 2, only: 1.6 };

/**
 * How long the header takes to draw a name it is told as the stack reports its progress: the word
 * comes to JS, renders, and the native header draws it, about three frames in all, measured at 20
 * to 55 ms on recordings. A rising screen covers several lines of text in that time.
 */
const HEADER_DRAWS_IN = 45;
/** A frame at 60 Hz, and the most of its way a slide of 400 ms or more covers in a millisecond. */
const FRAME = 16;
const FASTEST = 2 / 400;

/**
 * How far the native stack says the screen is on its way in, when it says: its transition's own
 * progress, frame by frame. Outside a native stack's screen there is none.
 */
function useWayIn() {
  try {
    return useTransitionProgress().progress;
  } catch {
    return null;
  }
}

const EDGE_ONLY = { unstable_dismissalBoundsRect: { fromLeftEdge: EDGE_SWIPE } };

/**
 * Whether `route` is one a tile's link opened, which the system zooms out of the tile and back
 * into it. expo-router marks that route with the zoom's source and the route's own key, and turns
 * the system's zoom on for a route so marked only. A link from outside the app has neither.
 */
function opensFromTile(route: { key: string; params?: object }): boolean {
  const params = (route.params ?? {}) as Record<string, unknown>;
  return (
    typeof params.__internal_expo_router_zoom_transition_source_id === "string" &&
    params.__internal_expo_router_zoom_transition_screen_id === route.key
  );
}

/**
 * A Pane's screen, zoomed in from its tile. It reports itself to the Workspace as it comes on
 * top, with the way to take this screen, by its key, back to the canvas. The Workspace decides
 * when: once its Pane closes, or its Tab is left with one Pane, or at once for a Pane already gone.
 */
export default function PaneRoute() {
  const { paneId, enter, leaving: leavingAs } = useLocalSearchParams<Params>();
  const session = useWorkspace();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const route = useRoute();
  const focused = useIsFocused();
  const { tabs } = session.view.workspace;
  const listed = tabs.flatMap((tab) => tab.panes).find((pane) => pane.id === paneId);
  // The Pane as shown last, with its screen, which stay on screen on its way out, and the
  // Workspace that listed it.
  const [last, setLast] = useState(listed);
  if (listed !== undefined && listed !== last) setLast(listed);
  const read = session.screens[paneId];
  const [lastRead, setLastRead] = useState(read);
  if (read !== undefined && read !== lastRead) setLastRead(read);
  const here = `${session.machineId}/${session.workspaceId}`;
  const [home, setHome] = useState(listed === undefined ? null : here);
  if (listed !== undefined && home !== here) setHome(here);
  // Read as the Workspace takes the screen away, in an effect of its own, which runs after this.
  const isSliding = useSliding();
  const sliding = useRef(false);
  useEffect(() => {
    sliding.current = isSliding;
  }, [isSliding]);

  const slide = useContentSlide();
  const header = use(HeaderInset);
  // The view around the screen, which takes a swipe from the left edge and holds the screen.
  const held = useRef<EdgeSwipeRef>(null);

  // Whether the Workspace took this screen away, and not the person by a swipe.
  const popped = useRef(false);
  const pop = () => {
    popped.current = true;
    navigation.dispatch({
      type: "POP",
      payload: { count: 1 },
      source: route.key,
      target: navigation.getState()?.key,
    });
  };
  // The screen leaves the way its `leaving` param says, which the system reads from the screen as
  // it pops. The pop is asked once the system's screen has the param: a frame after this one
  // renders with it, and after the UI thread has done what was queued for it by then. Asked
  // sooner, a busy UI thread takes both as one change, and the screen leaves the way it came in.
  const leavesAs = useRef(leavingAs);
  const popping = useRef<PaneLeaving | null>(null);
  const popSoon = () => {
    popping.current = null;
    requestAnimationFrame(() =>
      scheduleOnUI(() => {
        "worklet";
        scheduleOnRN(pop);
      }),
    );
  };
  const popAs = (leaving: PaneLeaving) => {
    popping.current = leaving;
    navigation.setParams({ leaving } as never);
    if (leavesAs.current === leaving) popSoon();
  };
  const rendersAs = useEffectEvent((leaving: PaneLeaving | undefined) => {
    leavesAs.current = leaving;
    if (popping.current !== null && popping.current === leaving) popSoon();
  });
  useEffect(() => {
    rendersAs(leavingAs);
  }, [leavingAs]);
  // What moves the screen away tells the Workspace so: the system's transition, which the
  // canvas's screen reports, or the stage's picture, over a pop that shows nothing.
  const way = zoomOutWay(
    enter,
    process.env.EXPO_OS === "android" ? "android" : "ios",
    opensFromTile(route),
  );
  const zoomOut = () => {
    if (way === "system") pop();
    if (way === "back") popAs("zoom");
    if (way !== "shrink") return;
    slide.zoomOut(
      paneId,
      { anchor: header, scale: PANE_TEXT_SCALE },
      (covered) => popAs(covered ? "zoom" : "fade"),
      session.paneMoved,
    );
  };
  const leave = (animated: boolean) => {
    if (animated) return zoomOut();
    // It shows already what it leaves for, so the fade hides the screen under it drawing late. A
    // slide's picture hides it already, and the way out would show as the picture leaves.
    popAs(sliding.current ? "none" : "fade");
  };
  // Whether a swipe let go far enough has this screen on its way out. The Workspace shows its
  // canvas from then on, while the stack keeps this route on top until the system's zoom has
  // ended, most of a second later. Until then the screen keeps its Pane's page, which the zoom
  // shrinks into the tile, and no longer reports itself.
  const [swipedOut, setSwipedOut] = useState(false);
  // Every Pane screen that comes on top reports itself, one whose Pane closed before it came in
  // too, so the Workspace takes it away.
  const show = useEffectEvent(() =>
    session.onShow({
      id: paneId,
      pane: listed ?? last ?? null,
      zooms: enter === undefined,
      slides: enter === "right" || enter === "down",
      out: way === "shrink" ? "stage" : "system",
      leave,
    }),
  );
  useEffect(() => {
    if (focused && !swipedOut) show();
  }, [focused, listed, swipedOut]);
  // The screen starting in, and there: the header names a Pane that grows out of its tile as it
  // starts, and the canvas draws under it once it is in.
  const moving = useEffectEvent(() => session.paneMoving(paneId));
  const shownIn = useEffectEvent(() => session.paneIn(paneId));
  // The system's zoom dims the canvas as it starts and shows the tile's first growth two or three
  // frames on: named as it starts, the Pane would be in the header before anything grew.
  const grows = process.env.EXPO_OS === "ios" && opensFromTile(route);
  // A Split Down's screen comes up from below and moves nothing else. As it starts it is behind
  // the bar, and what showed is whole under a header that would name the new Pane already. The
  // header names it once the screen first changes what shows, by the stack's own word of how far
  // up it is: see `riseShows`. The screen all the way in names it too, should the stack say
  // nothing on the way.
  const wayIn = useWayIn();
  const rises = enter === "down" && wayIn !== null;
  const bar = use(BarInset);
  const { height } = useWindowDimensions();
  const named = useRef(false);
  const sample = useRef<{ progress: number; at: number } | null>(null);
  // The system zooms such a screen out by a swipe from the left edge too, with no word to the
  // Workspace but the screen starting out unasked. The view around the screen says, as the
  // finger lifts, whether the swipe was let go short. The stack says so only once the screen is
  // back, or gone: the Workspace would hold Back that long over a canvas that shows already.
  usePreventZoomTransitionDismissal(EDGE_ONLY);
  const swiped = useEffectEvent((phase: "moving" | "back" | "gone") => {
    // A swipe that ends after the Workspace took the screen away takes nothing away.
    if (phase === "gone" && (popped.current || !navigation.isFocused())) return;
    setSwipedOut(phase === "gone");
    session.swipe(phase);
  });
  useEffect(() => {
    const starts = navigation.addListener("transitionStart", (event) => {
      if (event.data.closing) {
        // A screen another one covers starts out too, no longer in focus by then.
        if (grows && !popped.current && navigation.isFocused()) {
          swiped("moving");
          void held.current?.letGo().then((short) => {
            if (short !== null) swiped(short ? "back" : "gone");
          });
        }
        return;
      }
      if (grows) requestAnimationFrame(() => requestAnimationFrame(moving));
      // A screen that comes up from below is named by how far up it is: see `risen`.
      else if (!rises) moving();
    });
    const ends = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) shownIn();
    });
    const cancels = navigation.addListener("gestureCancel", () => {
      if (grows) swiped("back");
    });
    return () => {
      starts();
      ends();
      cancels();
    };
  }, [navigation, grows, rises]);
  const risen = useEffectEvent((progress: number) => {
    if (named.current) return;
    const { screens, named: over, only } = session;
    // What shows under the rising screen: the Pane it split from, or its Tab's only Pane.
    const under = over?.id === paneId ? null : (over ?? only);
    const page = under === null ? PAGE.screen : over === null ? PAGE.only : PAGE.screen;
    const own = textBottom(screens[paneId]?.rows, PAGE.text, PAGE.screen) > 0;
    const shows = riseShows({
      height,
      bar,
      coveredTo:
        header + textBottom(under === null ? undefined : screens[under.id]?.rows, PAGE.text, page),
      // Its text starts at its top; with none, its Session's state is in the middle of its page.
      ownFrom: own ? header + PAGE.text.vertical * PAGE.screen : (header + height - bar) / 2,
    });
    // Where the screen will be once the header has drawn the name, at the pace it rises now. The
    // stack's words can come two to a frame, which says nothing of the pace: it is taken over a
    // frame at least, and looks no further ahead than the screen can rise in that time.
    const at = performance.now();
    const last = sample.current;
    if (last === null || at - last.at >= FRAME) sample.current = { progress, at };
    const pace = last === null ? 0 : (progress - last.progress) / Math.max(at - last.at, FRAME);
    const ahead = Math.min(Math.max(0, pace) * HEADER_DRAWS_IN, FASTEST * HEADER_DRAWS_IN);
    if (progress + ahead < shows) return;
    named.current = true;
    moving();
  });
  useEffect(() => {
    if (!rises || wayIn === null) return;
    const listener = wayIn.addListener(({ value }) => risen(value));
    return () => wayIn.removeListener(listener);
  }, [rises, wayIn]);

  // A screen the stage's picture takes away has no zoom of the system's to swipe out by. Its
  // swipe moves a picture of it the same way, over the canvas put under the screen meanwhile.
  const swipe = useRef<Swipe | null>(null);
  // The Workspace as it is when the swipe comes to ask of it, some renders after its start.
  const now = useRef(session);
  useEffect(() => {
    now.current = session;
  });
  const { width } = useWindowDimensions();
  // A swipe zooms out the screen it began on. Let go after a Tab or a Workspace picked meanwhile
  // put another Pane's screen or a canvas in its place, it does nothing to that.
  const zoomOutOwn = () => {
    const { view, zoomed, zoomOut } = now.current;
    const own = navigation.isFocused() && view.kind === "tabs" && zoomed?.id === paneId;
    if (own && !popped.current) zoomOut();
  };
  const onSwipe = (event: EdgeSwipeEvent) => {
    // The system's zoom follows the swipe itself, but takes none whose first move is long, as a
    // quick one's is. Let go far enough, a swipe it did not take zooms out as Zoom Out does.
    if (way === "system") {
      const zooms = event.phase === "end" && !event.cancelled && !event.taken;
      if (zooms && swipeCommits(event, width)) zoomOutOwn();
      return;
    }
    if (event.phase === "start") {
      swipe.current = slide.swipeOut(
        paneId,
        { anchor: header, scale: PANE_TEXT_SCALE },
        { x: event.x, y: event.y },
        {
          hold: () => held.current?.hold() ?? Promise.resolve(false),
          release: (leaves) => held.current?.finish(!leaves) ?? Promise.resolve(),
          zoomOut: zoomOutOwn,
          moved: () => now.current.swipe("moving"),
          back: () => now.current.swipe("back"),
        },
      );
    }
    if (event.phase === "end") swipe.current?.end(event.cancelled ? null : event);
    else swipe.current?.drag(event);
    if (event.phase === "end") swipe.current = null;
  };

  // Told to leave, as another Tab or Workspace is selected, it shows what it leaves for already:
  // the Pane that one is zoomed into, whose screen takes this one's place, or the canvas under it.
  // Its way out then does not show, nor does the time iOS holds it while the Workspaces sheet goes
  // down. A screen whose Pane closed keeps that Pane's last screen instead, and fades with it:
  // nothing covers the change, and the canvas shown here would show before the fade and not in it.
  // Off the top, on its way out, the screen keeps showing what it showed on top.
  const { zoomed, view } = session;
  const closed = listed === undefined && home === here;
  const leaves = view.kind === "tabs" && zoomed?.id !== paneId && !closed;
  const [left, setLeft] = useState(false);
  if (focused && left !== leaves) setLeft(leaves);
  // A screen a swipe has on its way out shows its own Pane to the end.
  const leaving = !swipedOut && (focused ? leaves : left);
  // On top, showing its own Pane, under no state of the Machine's: then it takes the swipe. What
  // takes the swipe stays around whatever the screen shows, to let go of a screen it holds.
  const swipes = focused && !leaving && !swipedOut && view.kind === "tabs" && !closed;
  return (
    <PaneSwipe ref={held} edge={swipes ? EDGE_SWIPE : null} onSwipe={onSwipe}>
      {leaving && zoomed !== null ? (
        <PaneScreen session={session} pane={zoomed} />
      ) : leaving ? (
        <CanvasScreen session={session} />
      ) : last === undefined ? null : (
        <PaneScreen session={session} pane={last} kept={lastRead} />
      )}
    </PaneSwipe>
  );
}

/** A Pane screen comes in and leaves as its link says: see `paneTransition`. */
export function paneOptions({
  route,
}: {
  route: { params?: object };
}): NativeStackNavigationOptions {
  const { enter, leaving } = (route.params as Partial<Params> | undefined) ?? {};
  return paneTransition(enter, leaving, process.env.EXPO_OS === "android" ? "android" : "ios");
}
