import type { JSX } from "react";

import type { WorkspaceSession } from "./session";

/**
 * The selected Tab's canvas. Implemented per platform in `screen.ios.tsx` and
 * `screen.android.tsx`. With `keys`, a tap on a Tab of one Pane raises the keyboard with the key
 * row, until `keys` turns false.
 */
export default function CanvasScreen(props: {
  session: WorkspaceSession;
  keys?: boolean;
}): JSX.Element;
