import type { JSX } from "react";

import type { Pane } from "@/shared/machines/model";

import type { WorkspaceSession } from "./session";

/** A Pane's screen. Implemented per platform in `pane-screen.ios.tsx` and `pane-screen.android.tsx`. */
export default function PaneScreen(props: { session: WorkspaceSession; pane: Pane }): JSX.Element;
