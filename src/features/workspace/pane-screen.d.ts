import type { JSX } from "react";

import type { Pane, PaneScreen as Screen } from "@/shared/machines/model";

import type { WorkspaceSession } from "./session";

/**
 * A Pane's screen. `kept` is the screen last read of the Pane, which shows once the Workspace no
 * longer has one for it, as a closed Pane's screen leaves. Implemented per platform in
 * `pane-screen.ios.tsx` and `pane-screen.android.tsx`. With `live`, the Pane's live terminal shows
 * over that screen where the platform has one; the Machine binds one terminal per Pane on this
 * device, so only one screen of a Pane takes it at a time. With `keys`, a tap on it raises the
 * keyboard with the key row, until `keys` turns false. `over` says the screen came in at once
 * over the same page, which a platform that draws its own a few frames late lets show until then.
 */
export default function PaneScreen(props: {
  session: WorkspaceSession;
  pane: Pane;
  kept?: Screen;
  live?: boolean;
  keys?: boolean;
  over?: boolean;
}): JSX.Element;
