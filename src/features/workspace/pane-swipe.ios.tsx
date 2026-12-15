import { use, type ReactNode, type Ref } from "react";
import { StyleSheet } from "react-native";

import { EdgeSwipe, type EdgeSwipeEvent, type EdgeSwipeRef } from "@/modules/edge-swipe";

import { HeaderInset } from "./frame-model";
import type PaneSwipeContract from "./pane-swipe";
import { pageCorner, paneTextScale, TILE_TEXT } from "./snapshot";
import { useTerminalColors, useTerminalFontSize } from "./terminal";

/**
 * The screen lands on its Pane's tile as the system's zoom out lands it: the page from under the
 * header down, at the tile's text size, over the page's own background.
 */
export default function PaneSwipe({
  pane,
  edge,
  onSwipe,
  ref,
  children,
}: {
  pane: string;
  edge: number | null;
  onSwipe: (event: EdgeSwipeEvent) => void;
  ref?: Ref<EdgeSwipeRef>;
  children: ReactNode;
}) {
  const header = use(HeaderInset);
  const terminal = useTerminalColors();
  const scale = paneTextScale(useTerminalFontSize());
  return (
    <EdgeSwipe
      ref={ref}
      style={styles.fill}
      edge={edge ?? undefined}
      target={pane}
      anchor={pageCorner(header, TILE_TEXT, scale)}
      scale={scale}
      fill={terminal.background}
      onSwipe={({ nativeEvent }) => onSwipe(nativeEvent)}
    >
      {children}
    </EdgeSwipe>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });

PaneSwipe satisfies typeof PaneSwipeContract;
