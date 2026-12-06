import type { JSX } from "react";

import type { WorkspaceSession } from "./session";

/**
 * The selected Tab's canvas. Implemented per platform in `screen.ios.tsx` and
 * `screen.android.tsx`. With `live`, a Tab of one Pane shows its live terminal: give it to one
 * canvas of the Workspace at a time, as a second claim of the Pane takes the first one's place.
 * With `keys`, a tap on a Tab of one Pane raises the keyboard with the key row, until `keys` turns
 * false.
 */
export default function CanvasScreen(props: {
  session: WorkspaceSession;
  live?: boolean;
  keys?: boolean;
}): JSX.Element;
