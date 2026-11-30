import { Host } from "@expo/ui";
import { ZStack } from "@expo/ui/swift-ui";
import { background, clipShape, frame, strokeBorder } from "@expo/ui/swift-ui/modifiers";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import type { Pane } from "@/shared/machines/model";
import { useColors } from "@/shared/theme/colors";

import { CANVAS } from "./canvas";
import { PaneSnapshot } from "./components/ios/pane-snapshot";
import { BarInset, HeaderInset } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { PANE_TEXT_SCALE, TILE_TEXT } from "./snapshot";
import { useTerminalColors } from "./terminal";

const CORNER = 16;

/**
 * The Pane's last screen, larger, filling the space between the bars. The zoom from a tile grows
 * the tile into this snapshot's top-left corner: see `zoomAlignment`.
 */
export default function PaneScreen({ session, pane }: { session: WorkspaceSession; pane: Pane }) {
  const colors = useColors();
  const terminal = useTerminalColors();
  const inset = use(BarInset);
  const header = use(HeaderInset);
  return (
    // Opaque, so the zoom grows this screen alone out of the tile, not the canvas behind it.
    <View
      style={[
        styles.fill,
        {
          paddingTop: header + 8,
          paddingBottom: inset + 8,
          backgroundColor: colors.background,
        },
      ]}
    >
      <Host style={styles.snapshot} ignoreSafeArea="all">
        <ZStack
          modifiers={[
            frame({ maxWidth: FILL, maxHeight: FILL }),
            background(terminal.background),
            clipShape("roundedRectangle", CORNER),
            strokeBorder({
              content: colors.separator,
              style: { lineWidth: 1 },
              shape: "roundedRectangle",
              cornerRadius: CORNER,
            }),
          ]}
        >
          <PaneSnapshot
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
  fill: { flex: 1, paddingHorizontal: CANVAS.side },
  snapshot: { flex: 1 },
});

PaneScreen satisfies typeof PaneScreenContract;
