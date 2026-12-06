import { use, type ReactNode } from "react";
import { StyleSheet } from "react-native";

import { EdgeSwipe, type EdgeSwipeEvent } from "@/modules/edge-swipe";

import { HeaderInset } from "./frame-model";
import type PaneSwipeContract from "./pane-swipe";
import { PANE_TEXT_SCALE, pageCorner, TILE_TEXT } from "./snapshot";
import { useTerminalColors } from "./terminal";

/**
 * The screen lands on its Pane's tile as the system's zoom out lands it: the page from under the
 * header down, at the tile's text size, over the page's own background.
 */
export default function PaneSwipe({
  pane,
  edge,
  onSwipe,
  children,
}: {
  pane: string;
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
      anchor={pageCorner(header, TILE_TEXT, PANE_TEXT_SCALE)}
      scale={PANE_TEXT_SCALE}
      fill={terminal.background}
      onSwipe={({ nativeEvent }) => onSwipe(nativeEvent)}
    >
      {children}
    </EdgeSwipe>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });

PaneSwipe satisfies typeof PaneSwipeContract;
