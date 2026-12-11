import { use, type ReactNode } from "react";
import { StyleSheet } from "react-native";

import { EdgeSwipe, type EdgeSwipeEvent } from "@/modules/edge-swipe";

import { HeaderInset } from "./frame-model";
import type PaneSwipeContract from "./pane-swipe";
import { pageCorner, TILE_TEXT } from "./snapshot";
import { useTerminalColors } from "./terminal";

/**
 * The screen lands on its Pane's tile as the system's zoom out lands it: the page from under the
 * header down, `zoom` times smaller, the tile's text size, over the page's own background.
 */
export default function PaneSwipe({
  pane,
  zoom,
  edge,
  onSwipe,
  children,
}: {
  pane: string;
  zoom: number;
  edge: number | null;
  onSwipe: (event: EdgeSwipeEvent) => void;
  children: ReactNode;
}) {
  const header = use(HeaderInset);
  const terminal = useTerminalColors();
  return (
    <EdgeSwipe
      style={styles.fill}
      edge={edge ?? undefined}
      target={pane}
      anchor={pageCorner(header, TILE_TEXT, zoom)}
      scale={zoom}
      fill={terminal.background}
      onSwipe={({ nativeEvent }) => onSwipe(nativeEvent)}
    >
      {children}
    </EdgeSwipe>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });

PaneSwipe satisfies typeof PaneSwipeContract;
