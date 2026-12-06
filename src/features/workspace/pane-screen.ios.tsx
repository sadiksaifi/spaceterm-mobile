import { Host } from "@expo/ui";
import { ZStack } from "@expo/ui/swift-ui";
import { background, frame } from "@expo/ui/swift-ui/modifiers";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import { Terminal } from "@/modules/terminal";
import type { Pane, PaneScreen as Screen } from "@/shared/machines/model";
import { usePreferences } from "@/shared/preferences/provider";

import { PaneSnapshot } from "./components/ios/pane-snapshot";
import { BarInset, HeaderInset } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { PANE_TEXT_SCALE, TILE_TEXT } from "./snapshot";
import { useTerminalColors } from "./terminal";
import { text } from "./text";

/** The live terminal's grid starts where the snapshot's text does. */
const GRID_INSET = {
  horizontal: TILE_TEXT.horizontal * PANE_TEXT_SCALE,
  vertical: TILE_TEXT.vertical * PANE_TEXT_SCALE,
};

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
  const { fontSize } = usePreferences();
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
      {/* Another Pane's screen in its place comes in a host of its own, as on the canvas. */}
      <Host key={`snapshot/${pane.id}`} style={styles.snapshot} ignoreSafeArea="all">
        <ZStack
          modifiers={[frame({ maxWidth: FILL, maxHeight: FILL }), background(terminal.background)]}
        >
          <PaneSnapshot
            screen={session.screens[pane.id] ?? kept}
            terminal={terminal}
            scale={PANE_TEXT_SCALE}
            text={TILE_TEXT}
          />
        </ZStack>
      </Host>
      {live && (
        <Terminal
          // A Pane of its own: another Pane's held modifiers and keyboard do not carry over.
          key={`terminal/${pane.id}`}
          style={[styles.terminal, { top: header, bottom: inset }]}
          machineId={session.machineId}
          workspaceId={session.workspaceId}
          paneId={pane.id}
          colors={terminal}
          fontSize={fontSize}
          inset={GRID_INSET}
          active={keys}
          keyboardLabel={text.showKeyboard}
        />
      )}
    </View>
  );
}

const FILL = Number.POSITIVE_INFINITY;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  snapshot: { flex: 1 },
  terminal: { position: "absolute", left: 0, right: 0 },
});

PaneScreen satisfies typeof PaneScreenContract;
