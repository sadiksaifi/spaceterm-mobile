import { Host } from "@expo/ui";
import { ZStack } from "@expo/ui/swift-ui";
import { background, frame } from "@expo/ui/swift-ui/modifiers";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import type { Pane, PaneScreen as Screen } from "@/shared/machines/model";

import { LiveTerminal } from "./components/ios/live-terminal";
import { PaneSnapshot } from "./components/ios/pane-snapshot";
import { BarInset, closePaneAction, HeaderInset } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { pageCorner, paneTextScale, TILE_TEXT } from "./snapshot";
import { useTerminalColors, useTerminalFontSize } from "./terminal";

/**
 * The Pane's last screen, larger, on the whole page in the terminal's background, with the text
 * between the bars, and with `live` its live terminal over it. The snapshot shows until the
 * terminal has a screen, and again once the Pane has no Terminal Session. The zoom from a tile
 * grows the tile into this snapshot's top-left corner: see `zoomAlignment`.
 */
export default function PaneScreen({
  session,
  pane,
  kept,
  live = false,
  keys = false,
}: {
  session: WorkspaceSession;
  pane: Pane;
  kept?: Screen;
  live?: boolean;
  keys?: boolean;
}) {
  const terminal = useTerminalColors();
  const inset = use(BarInset);
  const header = use(HeaderInset);
  const fontSize = useTerminalFontSize();
  const scale = paneTextScale(fontSize);
  const corner = pageCorner(header, TILE_TEXT, scale);
  return (
    // Opaque, so the zoom grows this screen alone out of the tile, not the canvas behind it.
    <View
      style={[
        styles.fill,
        {
          paddingTop: corner.y,
          paddingBottom: inset,
          backgroundColor: terminal.background,
        },
      ]}
    >
      {/* VoiceOver reads the live terminal's own lines, not the snapshot under it. */}
      <View style={[styles.fill, { marginLeft: corner.x }]} accessibilityElementsHidden={live}>
        {/* Another Pane's screen in its place comes in a host of its own, as on the canvas. */}
        <Host key={`snapshot/${pane.id}`} style={styles.fill} ignoreSafeArea="all">
          <ZStack
            modifiers={[
              frame({ maxWidth: FILL, maxHeight: FILL }),
              background(terminal.background),
            ]}
          >
            <PaneSnapshot
              screen={session.screens[pane.id] ?? kept}
              terminal={terminal}
              scale={scale}
              text={TILE_TEXT}
            />
          </ZStack>
        </Host>
      </View>
      {live && (
        <LiveTerminal
          session={session}
          paneId={pane.id}
          active={keys}
          onClosePane={closePaneAction(session, pane)}
        />
      )}
    </View>
  );
}

const FILL = Number.POSITIVE_INFINITY;

const styles = StyleSheet.create({
  fill: { flex: 1 },
});

PaneScreen satisfies typeof PaneScreenContract;
