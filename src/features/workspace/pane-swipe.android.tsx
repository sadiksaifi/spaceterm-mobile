import type { ReactNode } from "react";

import type PaneSwipeContract from "./pane-swipe";

export default function PaneSwipe({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

PaneSwipe satisfies typeof PaneSwipeContract;
