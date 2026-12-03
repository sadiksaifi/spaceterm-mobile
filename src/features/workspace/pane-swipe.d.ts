import type { JSX, ReactNode } from "react";

import type { EdgeSwipeEvent } from "@/modules/edge-swipe";

/**
 * A Pane screen's content. On iOS it takes the swipe right that lands within `edge` points of the
 * screen's left edge, and zooms the screen out by it, into the tile of `pane` on the canvas: see
 * `EdgeSwipe`. `onSwipe` says how the swipe goes. With `edge` `null`, and on Android, where the
 * system's Back zooms out, it takes none. Implemented per platform in `pane-swipe.ios.tsx` and
 * `pane-swipe.android.tsx`.
 */
export default function PaneSwipe(props: {
  pane: string;
  edge: number | null;
  onSwipe: (event: EdgeSwipeEvent) => void;
  children: ReactNode;
}): JSX.Element;
