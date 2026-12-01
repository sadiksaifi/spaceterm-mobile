import type { NativeStackNavigationOptions, NativeStackNavigationProp } from "expo-router";
import { useIsFocused, useLocalSearchParams, useNavigation, useRoute } from "expo-router";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { BackHandler } from "react-native";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { useContentSlide, useSliding } from "./content-slide";
import { HeaderInset } from "./frame-model";
import PaneScreen from "./pane-screen";
import CanvasScreen from "./screen";
import { useWorkspace, type PaneEnter } from "./session";
import { PANE_TEXT_SCALE } from "./snapshot";
import { paneTransition, zoomOutWay, type PaneLeaving } from "./zoom-out";

type Params = { paneId: string; enter?: PaneEnter; leaving?: PaneLeaving };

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

  const pop = () =>
    navigation.dispatch({
      type: "POP",
      payload: { count: 1 },
      source: route.key,
      target: navigation.getState()?.key,
    });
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
  // Every Pane screen that comes on top reports itself, one whose Pane closed before it came in
  // too, so the Workspace takes it away.
  const show = useEffectEvent(() =>
    session.onShow({
      id: paneId,
      pane: listed ?? last ?? null,
      zooms: enter === undefined,
      out: way === "shrink" ? "stage" : "system",
      leave,
    }),
  );
  useEffect(() => {
    if (focused) show();
  }, [focused, listed]);
  // Android's Back zooms out as Zoom Out does, unless the Machine's state covers the screen.
  const back = useEffectEvent(() => {
    if (session.view.kind !== "tabs") return false;
    session.zoomOut();
    return true;
  });
  useEffect(() => {
    if (process.env.EXPO_OS !== "android" || !focused) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", back);
    return () => subscription.remove();
  }, [focused]);
  // The screen starting in, and there: the header names a Pane that grows out of its tile as it
  // starts, and the canvas draws under it once it is in.
  const moving = useEffectEvent(() => session.paneMoving(paneId));
  const shownIn = useEffectEvent(() => session.paneIn(paneId));
  // The system's zoom dims the canvas as it starts and shows the tile's first growth two or three
  // frames on: named as it starts, the Pane would be in the header before anything grew.
  const grows = process.env.EXPO_OS === "ios" && opensFromTile(route);
  useEffect(() => {
    const starts = navigation.addListener("transitionStart", (event) => {
      if (event.data.closing) return;
      if (grows) requestAnimationFrame(() => requestAnimationFrame(moving));
      else moving();
    });
    const ends = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) shownIn();
    });
    return () => {
      starts();
      ends();
    };
  }, [navigation, grows]);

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
  if (leaving && zoomed !== null) return <PaneScreen session={session} pane={zoomed} />;
  if (leaving) return <CanvasScreen session={session} />;
  if (last === undefined) return null;
  return <PaneScreen session={session} pane={last} kept={lastRead} />;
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
