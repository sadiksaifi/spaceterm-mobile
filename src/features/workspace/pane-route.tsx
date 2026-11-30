import type { NativeStackNavigationOptions, NativeStackNavigationProp } from "expo-router";
import { useIsFocused, useLocalSearchParams, useNavigation, useRoute } from "expo-router";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { BackHandler } from "react-native";

import { useContentSlide, useSliding } from "./content-slide";
import { HeaderInset } from "./frame-model";
import PaneScreen from "./pane-screen";
import CanvasScreen from "./screen";
import { useWorkspace, type PaneEnter } from "./session";
import { PANE_TEXT_SCALE } from "./snapshot";
import { paneTransition, zoomOutWay, type PaneLeaving } from "./zoom-out";

type Params = { paneId: string; enter?: PaneEnter; leaving?: PaneLeaving };

/**
 * A Pane's screen, zoomed in from its tile. It reports itself to the Workspace as it comes on
 * top, with the way to take this screen, by its key, back to the canvas. The Workspace decides
 * when: once its Pane closes, or its Tab is left with one Pane, or at once for a Pane already gone.
 */
export default function PaneRoute() {
  const { paneId, enter } = useLocalSearchParams<Params>();
  const session = useWorkspace();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const route = useRoute();
  const focused = useIsFocused();
  const { tabs } = session.view.workspace;
  const listed = tabs.flatMap((tab) => tab.panes).find((pane) => pane.id === paneId);
  // The Pane as shown last, which stays on screen on its way out.
  const [last, setLast] = useState(listed);
  if (listed !== undefined && listed !== last) setLast(listed);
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
  const popAs = (leaving: PaneLeaving) => {
    navigation.setParams({ leaving } as never);
    requestAnimationFrame(pop);
  };
  const zoomOut = () => {
    const way = zoomOutWay(enter, process.env.EXPO_OS === "android" ? "android" : "ios");
    if (way === "system") return pop();
    if (way === "back") return popAs("zoom");
    slide.zoomOut(paneId, { anchor: header, scale: PANE_TEXT_SCALE }, (covered) =>
      popAs(covered ? "zoom" : "fade"),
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
    session.onShow({ id: paneId, pane: listed ?? last ?? null, leave }),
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
  const shownIn = useEffectEvent(() => session.paneIn(paneId));
  useEffect(
    () =>
      navigation.addListener("transitionEnd", (event) => {
        if (!event.data.closing) shownIn();
      }),
    [navigation],
  );

  // Told to leave, as another Tab or Workspace is selected, it shows what it leaves for already:
  // the Pane that one is zoomed into, whose screen takes this one's place, or the canvas under it.
  // Its way out then does not show, nor does the time iOS holds it while the Workspaces sheet goes
  // down.
  const { zoomed, view } = session;
  const leaving = focused && view.kind === "tabs" && zoomed?.id !== paneId;
  if (leaving && zoomed !== null) return <PaneScreen session={session} pane={zoomed} />;
  if (leaving) return <CanvasScreen session={session} />;
  if (last === undefined) return null;
  return <PaneScreen session={session} pane={last} />;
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
