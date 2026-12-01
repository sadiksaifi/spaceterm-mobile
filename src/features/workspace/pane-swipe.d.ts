import type { JSX, ReactNode, Ref } from "react";

import type { EdgeSwipeEvent, EdgeSwipeRef } from "@/modules/edge-swipe";

/**
 * A Pane screen's content. On iOS it takes the swipe right that lands within `edge` points of the
 * screen's left edge, reports it, and holds the screen's pop open for it: see `EdgeSwipe`. With
 * `edge` `null`, and on Android, where the system's Back zooms out, it takes none. Implemented
 * per platform in `pane-swipe.ios.tsx` and `pane-swipe.android.tsx`.
 */
export default function PaneSwipe(props: {
  ref?: Ref<EdgeSwipeRef>;
  edge: number | null;
  onSwipe: (event: EdgeSwipeEvent) => void;
  children: ReactNode;
}): JSX.Element;
