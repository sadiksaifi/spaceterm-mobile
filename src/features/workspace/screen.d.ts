import type { JSX } from "react";

import type { WorkspaceSession } from "./session";

/** The selected Tab's canvas. Implemented per platform in `screen.ios.tsx` and `screen.android.tsx`. */
export default function CanvasScreen(props: { session: WorkspaceSession }): JSX.Element;
