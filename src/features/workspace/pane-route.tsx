import type { NativeStackNavigationOptions } from "expo-router";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import PaneScreen from "./pane-screen";
import { useWorkspace, type PaneEnter } from "./session";

type Params = { paneId: string; enter?: PaneEnter };

/**
 * A Pane's screen, zoomed in from its tile. It goes back to the canvas once its Pane closes, or
 * its Tab is left with one Pane, which the canvas then shows on its own.
 */
export default function PaneRoute() {
  const { paneId } = useLocalSearchParams<Params>();
  const session = useWorkspace();
  const router = useRouter();
  const focused = useIsFocused();
  const { tabs } = session.view.workspace;
  const owner = tabs.find((tab) => tab.panes.some((pane) => pane.id === paneId));
  const listed = owner?.panes.find((pane) => pane.id === paneId);
  // The Pane as shown last, which stays on screen on its way out.
  const [last, setLast] = useState(listed);
  if (listed !== undefined && listed !== last) setLast(listed);
  const [tabId] = useState(owner?.id);
  const tab = tabs.find((each) => each.id === tabId);
  const gone =
    session.view.kind === "tabs" &&
    tab !== undefined &&
    (listed === undefined || tab.panes.length < 2);

  const show = useEffectEvent(() => listed && session.onShow(listed));
  useEffect(() => {
    if (focused) show();
  }, [focused, listed]);

  const left = useRef(false);
  useEffect(() => {
    if (!gone || !focused || left.current) return;
    left.current = true;
    router.back();
  }, [gone, focused, router]);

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
