import type { NativeStackNavigationOptions, NativeStackNavigationProp } from "expo-router";
import { useIsFocused, useLocalSearchParams, useNavigation, useRoute } from "expo-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useSliding } from "./content-slide";

import PaneScreen from "./pane-screen";
import CanvasScreen from "./screen";
import { useWorkspace, type PaneEnter } from "./session";

/**
 * `leaving`: set as the Workspace takes the screen away at once, which then fades out, or goes at
 * once under a slide's picture.
 */
type Params = { paneId: string; enter?: PaneEnter; leaving?: "fade" | "none" };

/**
 * A Pane's screen, zoomed in from its tile. It reports itself to the Workspace as it comes on
 * top, with the way to take this screen, by its key, back to the canvas. The Workspace decides
 * when: once its Pane closes, or its Tab is left with one Pane, or at once for a Pane already gone.
 */
export default function PaneRoute() {
  const { paneId } = useLocalSearchParams<Params>();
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

  const leave = (animated: boolean) => {
    const pop = () =>
      navigation.dispatch({
        type: "POP",
        payload: { count: 1 },
        source: route.key,
        target: navigation.getState()?.key,
      });
    if (animated) return pop();
    // It shows already what it leaves for, so the fade hides the screen under it drawing late. A
    // slide's picture hides it already, and the way out would show as the picture leaves.
    navigation.setParams({ leaving: sliding.current ? "none" : "fade" } as never);
    requestAnimationFrame(pop);
  };
  // Every Pane screen that comes on top reports itself, one whose Pane closed before it came in
  // too, so the Workspace takes it away.
  const show = useEffectEvent(() =>
    session.onShow({ id: paneId, pane: listed ?? last ?? null, leave }),
  );
  useEffect(() => {
    if (focused) show();
  }, [focused, listed]);
  const shownIn = useEffectEvent(() => session.paneIn());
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

/**
 * A Pane screen comes in as its link says: zoomed from its tile, from a split's side, faded in over
 * a screen that shows it already, or at once. One that comes in faded or at once shows what the
 * canvas under it showed, so on Android the canvas stays drawn under it: shown again, a screen
 * the system had put away draws a few frames late.
 */
export function paneOptions({
  route,
}: {
  route: { params?: object };
}): NativeStackNavigationOptions {
  const { enter, leaving } = (route.params as Partial<Params> | undefined) ?? {};
  const over = enter === "fade" || enter === "none";
  return {
    presentation: over && process.env.EXPO_OS === "android" ? "transparentModal" : "card",
    animation:
      leaving === "none"
        ? "none"
        : leaving === "fade" || enter === "fade"
          ? "fade"
          : enter === "none"
            ? "none"
            : enter === "right"
              ? "slide_from_right"
              : enter === "down"
                ? "slide_from_bottom"
                : "default",
  };
}
