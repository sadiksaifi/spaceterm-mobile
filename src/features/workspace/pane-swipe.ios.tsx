import type { ReactNode, Ref } from "react";
import { StyleSheet } from "react-native";

import { EdgeSwipe, type EdgeSwipeEvent, type EdgeSwipeRef } from "@/modules/edge-swipe";

import type PaneSwipeContract from "./pane-swipe";

export default function PaneSwipe({
  ref,
  edge,
  onSwipe,
  children,
}: {
  ref?: Ref<EdgeSwipeRef>;
  edge: number | null;
  onSwipe: (event: EdgeSwipeEvent) => void;
  children: ReactNode;
}) {
  return (
    <EdgeSwipe
      ref={ref}
      style={styles.fill}
      edge={edge ?? undefined}
      onSwipe={({ nativeEvent }) => onSwipe(nativeEvent)}
    >
      {children}
    </EdgeSwipe>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });

PaneSwipe satisfies typeof PaneSwipeContract;
