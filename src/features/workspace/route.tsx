import type { NativeStackNavigationProp } from "expo-router";
import { useIsFocused, useNavigation } from "expo-router";
import { useEffect, useEffectEvent, useState } from "react";

import type { Pane } from "@/shared/machines/model";

import { useCanvasShown } from "./content-slide";
import PaneScreen from "./pane-screen";
import CanvasScreen from "./screen";
import { useWorkspace } from "./session";

/**
 * The selected Tab's canvas, under any Pane screen zoomed in from it. A Tab selected zoomed into a
 * Pane shows that Pane's screen here until its own screen has come all the way in over it: the
 * system draws the new screen a frame or more after it is pushed, and shows this one meanwhile.
 * Then the canvas draws its tiles under that screen, so Zoom Out finds them drawn.
 */
export default function CanvasRoute() {
  const session = useWorkspace();
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  const focused = useIsFocused();
  const show = useEffectEvent(() => session.onShow(null));
  useEffect(() => {
    if (focused) show();
  }, [focused]);

  // The Pane shown here last, kept once its screen is pushed until that screen has come all the
  // way in, while it is still the one zoomed into. A Workspace that opens on a Pane's screen never
  // shows this canvas, so its own covering is not what ends it.
  const [held, setHeld] = useState<Pane | null>(null);
  const { ahead, settled } = session;
  if (ahead !== null && ahead !== held) setHeld(ahead);
  if (ahead === null && held !== null && (focused || settled === held.id)) setHeld(null);
  // The canvas's screen starting back on top, and there: the header and a zoom out wait for them.
  const canvasShown = useCanvasShown();
  const back = useEffectEvent(() => session.canvasBack());
  const backIn = useEffectEvent(() => session.canvasIn());
  useEffect(() => {
    const starts = navigation.addListener("transitionStart", (event) => {
      if (!event.data.closing) back();
    });
    const ends = navigation.addListener("transitionEnd", (event) => {
      if (event.data.closing) return setHeld(null);
      backIn();
      canvasShown();
    });
    return () => {
      starts();
      ends();
    };
  }, [navigation, canvasShown]);
  // On Android a Pane screen that zooms out leaves at once, with no transition for the stack to
  // report: the canvas is back as it takes the focus, and drawn two frames on.
  useEffect(() => {
    if (process.env.EXPO_OS !== "android" || !focused) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(canvasShown);
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, canvasShown]);

  const pane = ahead ?? (focused || session.zoomed?.id !== held?.id ? null : held);
  if (pane !== null) return <PaneScreen session={session} pane={pane} />;
  // Under a state of the Machine's, such as a dropped connection, the keys have nowhere to go.
  const keys = focused && !session.swiping && session.view.kind === "tabs";
  return <CanvasScreen session={session} live={focused} keys={keys} />;
}
