import type { NativeStackNavigationProp } from "expo-router";
import { useIsFocused, useNavigation } from "expo-router";
import { useEffect, useEffectEvent, useState } from "react";

import type { Pane } from "@/shared/machines/model";

import PaneScreen from "./pane-screen";
import CanvasScreen from "./screen";
import { useWorkspace } from "./session";

/**
 * The selected Tab's canvas, under any Pane screen zoomed in from it. A Tab selected zoomed into a
 * Pane shows that Pane's screen here until its own screen has come on top in its place: the system
 * draws the new screen a frame or more after it is pushed, and shows this one meanwhile.
 */
export default function CanvasRoute() {
  const session = useWorkspace();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const focused = useIsFocused();
  const show = useEffectEvent(() => session.onShow(null));
  useEffect(() => {
    if (focused) show();
  }, [focused]);

  // The Pane shown here last, kept once its screen is pushed until this canvas is covered, while
  // it is still the one zoomed into.
  const [held, setHeld] = useState<Pane | null>(null);
  const { ahead } = session;
  if (ahead !== null && ahead !== held) setHeld(ahead);
  if (ahead === null && focused && held !== null) setHeld(null);
  useEffect(
    () =>
      navigation.addListener("transitionEnd", (event) => {
        if (event.data.closing) setHeld(null);
      }),
    [navigation],
  );

  const pane = ahead ?? (focused || session.zoomed?.id !== held?.id ? null : held);
  if (pane !== null) return <PaneScreen session={session} pane={pane} />;
  return <CanvasScreen session={session} />;
}
