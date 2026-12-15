import type { JSX, ReactNode, Ref } from "react";

import type { EdgeSwipeEvent, EdgeSwipeRef } from "@/modules/edge-swipe";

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
  /** On iOS, takes the screen away as the swipe does, with no finger on it: see `EdgeSwipeRef`. */
  ref?: Ref<EdgeSwipeRef>;
  children: ReactNode;
}): JSX.Element;
