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

import { useContentSlide, useSliding } from "./content-slide";
import { BarInset, HeaderInset } from "./frame-model";
import { dropGrownCover } from "./growing-pane";
import PaneScreen from "./pane-screen";
import PaneSwipe from "./pane-swipe";
import { useReduceMotion } from "./reduce-motion";
import CanvasScreen from "./screen";
import { useWorkspace, type PaneEnter } from "./session";
import { pageCorner, paneTextScale, textBottom, TILE_TEXT } from "./snapshot";
import { useTerminalFontSize } from "./terminal";
import { EDGE_SWIPE, paneTransition, riseShows, zoomOutWay, type PaneLeaving } from "./zoom-out";

type Params = { paneId: string; enter?: PaneEnter; leaving?: PaneLeaving };

/**
 * How a Pane's text is drawn on the whole page, in the live terminal's `fontSize`: on its screen,
 * and as its Tab's `only` Pane on the canvas, from `corner`, below a header that ends at `header`.
 */
function pageText(fontSize: number) {
  const scale = paneTextScale(fontSize);
  return {
    text: TILE_TEXT,
    screen: scale,
    only: scale,
    corner: (header: number, scale: number) => pageCorner(header, TILE_TEXT, scale),
  };
}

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
  const onPage = pageText(useTerminalFontSize());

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
  const swipe = useRef<EdgeSwipeRef>(null);
  // As it is when the screen is told to leave, some renders after it reported itself.
  const reduced = useRef(false);
  const reducedNow = useReduceMotion();
  useEffect(() => {
    reduced.current = reducedNow;
  }, [reducedNow]);
  const zoomOut = () => {
    if (way === "system") return pop();
    // With Reduce Motion nothing shrinks or travels: the screen fades out over the canvas, as it
    // faded in.
    if (reduced.current) {
      dropGrownCover();
      session.paneMoved();
      return popAs("fade");
    }
    // The tile says how the page meets it, at the size it draws its text: this is for none.
    const staged = () =>
      slide.zoomOut(
        paneId,
        { anchor: onPage.corner(header, onPage.screen), scale: onPage.screen },
        (covered) => popAs(covered ? "zoom" : "fade"),
        session.paneMoved,
      );
    // On iOS the swipe's own view takes the screen away, as a swipe let go does, and reports it
    // as one: the same move from the same place, with nothing to wait for. A screen it cannot
    // hold leaves over the stage's picture instead, as every screen does on Android.
    const view = swipe.current;
    if (view === null || typeof view.leave !== "function") {
      // The card this screen grew out of may cover the canvas still, and goes before it shows.
      dropGrownCover();
      return staged();
    }
    const leave = () =>
      view.leave().then((took) => (took ? session.paneMoved() : staged()), staged);
    // The card this screen grew out of may cover the canvas still, and goes a frame before it.
    if (dropGrownCover()) requestAnimationFrame(leave);
    else void leave();
  };
  const leave = (animated: boolean) => {
    if (animated) return zoomOut();
    // It shows already what it leaves for, so the fade hides the screen under it drawing late. A
    // slide's picture hides it already, and the way out would show as the picture leaves.
    popAs(sliding.current ? "none" : "fade");
  };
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
    if (focused) show();
  }, [focused, listed]);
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
  // The system's zoom takes no gesture on a Pane screen: its drag down and pinch belong to the
  // terminal, and its swipe from the edge follows some swipes and not others. The one swipe that
  // leaves the screen is `PaneSwipe`'s, which zooms out every Pane screen the same way.
  usePreventZoomTransitionDismissal();
  useEffect(() => {
    const starts = navigation.addListener("transitionStart", (event) => {
      if (event.data.closing) return;
      if (grows) requestAnimationFrame(() => requestAnimationFrame(moving));
      // A screen that comes up from below is named by how far up it is: see `risen`.
      else if (!rises) moving();
    });
    const ends = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) shownIn();
    });
    return () => {
      starts();
      ends();
    };
  }, [navigation, grows, rises]);
  // On Android a screen that comes in at once, over the card that grew into it, has no transition
  // for the stack to report: it is in as it takes the focus, and drawn two frames on.
  useEffect(() => {
    if (process.env.EXPO_OS !== "android" || enter !== "none" || !focused) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(shownIn);
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, enter]);
  const risen = useEffectEvent((progress: number) => {
    if (named.current) return;
    const { screens, named: over, only } = session;
    // What shows under the rising screen: the Pane it split from, or its Tab's only Pane.
    const under = over?.id === paneId ? null : (over ?? only);
    const page = under === null ? onPage.screen : over === null ? onPage.only : onPage.screen;
    const own = textBottom(screens[paneId]?.rows, onPage.text, onPage.screen) > 0;
    const shows = riseShows({
      height,
      bar,
      coveredTo:
        onPage.corner(header, page).y +
        textBottom(under === null ? undefined : screens[under.id]?.rows, onPage.text, page),
      // Its text starts at its top; with none, its Session's state is in the middle of its page.
      ownFrom: own
        ? onPage.corner(header, onPage.screen).y + onPage.text.vertical * onPage.screen
        : (header + height - bar) / 2,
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

  // The Workspace as it is when the swipe reports, some renders after it began.
  const now = useRef(session);
  useEffect(() => {
    now.current = session;
  });
  const onSwipe = (event: EdgeSwipeEvent) => {
    // The Workspace has taken the screen away already, and the swipe is none of its own.
    if (popped.current) return;
    if (event.phase === "start") {
      // A screen another one covers takes no swipe, but stops taking one a render later.
      if (navigation.isFocused()) now.current.swipe("moving");
      return;
    }
    if (event.held) return now.current.swipe(event.out ? "gone" : "back");
    // A swipe that could not hold the screen, as its stack was still moving, moved nothing. Let
    // go far enough, it zooms out the screen it began on as Zoom Out does. Let go after a Tab or
    // a Workspace picked meanwhile put another screen in its place, it does nothing to that.
    const { view, zoomed, zoomOut } = now.current;
    const own = navigation.isFocused() && view.kind === "tabs" && zoomed?.id === paneId;
    if (event.out && own) zoomOut();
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
  const leaving = focused ? leaves : left;
  // On top, showing its own Pane, under no state of the Machine's, with no slide's picture over
  // it: then it takes the swipe. What takes the swipe stays around whatever the screen shows, and
  // a swipe under way ends as the screen stops taking one.
  const swipes = focused && !leaving && view.kind === "tabs" && !closed && !isSliding;
  return (
    <PaneSwipe ref={swipe} pane={paneId} edge={swipes ? EDGE_SWIPE : null} onSwipe={onSwipe}>
      {leaving && zoomed !== null ? (
        <PaneScreen session={session} pane={zoomed} />
      ) : leaving ? (
        <CanvasScreen session={session} />
      ) : last === undefined ? null : (
        // Live only on top: the canvas or a Pane screen that takes its place claims the Pane then.
        <PaneScreen
          session={session}
          pane={last}
          kept={lastRead}
          live={focused}
          keys={swipes}
          over={enter === "none"}
        />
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
