import { useIsFocused } from "expo-router";
import { useEffect, useEffectEvent } from "react";

import CanvasScreen from "./screen";
import { useWorkspace } from "./session";

/** The selected Tab's canvas, under any Pane screen zoomed in from it. */
export default function CanvasRoute() {
  const session = useWorkspace();
  const focused = useIsFocused();
  const show = useEffectEvent(() => session.onShow(null));
  useEffect(() => {
    if (focused) show();
  }, [focused]);
  return <CanvasScreen session={session} />;
}
