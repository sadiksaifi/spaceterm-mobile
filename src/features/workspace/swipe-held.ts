import { useEffect, useState } from "react";

import { addSwipeSettledListener } from "@/modules/edge-swipe";

/** Longer than a swipe's picture takes to land or spring back once let go. */
export const SWIPE_REST = 2000;

/**
 * Whether a swipe's picture of a Pane screen is on the move: from the time the Workspace starts
 * `swiping` until the edge swipe says its pictures are at rest, landed on their tile or sprung
 * back into place. The Workspace hears that the swipe ended before its picture is at rest, and on
 * a swipe that takes the screen away, hears that the screen is gone at its own time, before or
 * after. Should the edge swipe not say, the picture is taken to be at rest a while after the
 * swipe ends.
 */
export function useSwipeHeld(swiping: boolean): boolean {
  const [held, setHeld] = useState(false);
  const [was, setWas] = useState(swiping);
  if (was !== swiping) {
    setWas(swiping);
    // Held as a swipe starts. It goes on until its picture is at rest, whatever the Workspace says.
    if (swiping) setHeld(true);
  }
  useEffect(() => {
    if (!held) return;
    const settled = addSwipeSettledListener(() => setHeld(false));
    return () => settled.remove();
  }, [held]);
  useEffect(() => {
    if (!held || swiping) return;
    const timer = setTimeout(() => setHeld(false), SWIPE_REST);
    return () => clearTimeout(timer);
  }, [held, swiping]);
  return held;
}
