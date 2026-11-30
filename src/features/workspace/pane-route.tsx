import type { NativeStackNavigationOptions } from "expo-router";
import { useIsFocused, useLocalSearchParams, useNavigation, useRoute } from "expo-router";
import { useEffect, useEffectEvent, useState } from "react";

import PaneScreen from "./pane-screen";
import { useWorkspace, type PaneEnter } from "./session";

type Params = { paneId: string; enter?: PaneEnter };

/**
 * A Pane's screen, zoomed in from its tile. It reports itself to the Workspace as it comes on
 * top, with the way to take this screen, by its key, back to the canvas. The Workspace decides
 * when: once its Pane closes, or its Tab is left with one Pane, or at once for a Pane already gone.
 */
export default function PaneRoute() {
  const { paneId } = useLocalSearchParams<Params>();
  const session = useWorkspace();
  const navigation = useNavigation();
  const route = useRoute();
  const focused = useIsFocused();
  const { tabs } = session.view.workspace;
  const listed = tabs.flatMap((tab) => tab.panes).find((pane) => pane.id === paneId);
  // The Pane as shown last, which stays on screen on its way out.
  const [last, setLast] = useState(listed);
  if (listed !== undefined && listed !== last) setLast(listed);

  const leave = (animated: boolean) => {
    const pop = () =>
      navigation.dispatch({
        type: "POP",
        payload: { count: 1 },
        source: route.key,
        target: navigation.getState()?.key,
      });
    if (animated) return pop();
    navigation.setParams({ enter: "none" } as never);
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

  if (last === undefined) return null;
  return <PaneScreen session={session} pane={last} />;
}

/** A Pane screen comes in as its link says: zoomed from its tile, from a split's side, or at once. */
export function paneOptions({
  route,
}: {
  route: { params?: object };
}): NativeStackNavigationOptions {
  const enter = (route.params as Partial<Params> | undefined)?.enter;
  return {
    animation:
      enter === "none"
        ? "none"
        : enter === "right"
          ? "slide_from_right"
          : enter === "down"
            ? "slide_from_bottom"
            : "default",
  };
}
