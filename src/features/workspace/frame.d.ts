import type { JSX, ReactNode } from "react";

/**
 * The Workspace's header and bar around its routes. Implemented per platform in `frame.ios.tsx`
 * and `frame.android.tsx`.
 */
export default function WorkspaceFrame(props: { children: ReactNode }): JSX.Element;
