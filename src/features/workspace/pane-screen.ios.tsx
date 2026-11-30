import { Host } from "@expo/ui";
import { ZStack } from "@expo/ui/swift-ui";
import { background, frame } from "@expo/ui/swift-ui/modifiers";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import type { Pane } from "@/shared/machines/model";

import { PaneSnapshot } from "./components/ios/pane-snapshot";
import { BarInset, HeaderInset } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { PANE_TEXT_SCALE, TILE_TEXT } from "./snapshot";
import { useTerminalColors } from "./terminal";

/**
 * The Pane's last screen, larger, on the whole page in the terminal's background, with the text
 * between the bars. The zoom from a tile grows
 * the tile into this snapshot's top-left corner: see `zoomAlignment`.
 */
export default function PaneScreen({ session, pane }: { session: WorkspaceSession; pane: Pane }) {
  const terminal = useTerminalColors();
  const inset = use(BarInset);
  const header = use(HeaderInset);
  return (
    // Opaque, so the zoom grows this screen alone out of the tile, not the canvas behind it.
    <View
      style={[
        styles.fill,
        { paddingTop: header, paddingBottom: inset, backgroundColor: terminal.background },
      ]}
    >
      <Host style={styles.snapshot} ignoreSafeArea="all">
        <ZStack
          modifiers={[frame({ maxWidth: FILL, maxHeight: FILL }), background(terminal.background)]}
        >
          {/* Another Pane's screen in its place draws anew: SwiftUI keeps the text it drew. */}
          <PaneSnapshot
            key={pane.id}
            screen={session.screens[pane.id]}
            terminal={terminal}
            scale={PANE_TEXT_SCALE}
            text={TILE_TEXT}
          />
        </ZStack>
      </Host>
    </View>
  );
}

const FILL = Number.POSITIVE_INFINITY;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  snapshot: { flex: 1 },
});

PaneScreen satisfies typeof PaneScreenContract;
