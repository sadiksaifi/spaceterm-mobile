import { Box } from "@expo/ui/jetpack-compose";
import { fillMaxSize } from "@expo/ui/jetpack-compose/modifiers";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import type { Pane, PaneScreen as Screen } from "@/shared/machines/model";
import { ScreenHost } from "@/shared/ui/android/screen-host";

import { LiveTerminal } from "./components/android/live-terminal";
import { PaneSnapshot } from "./components/android/pane-snapshot";
import { BarInset, closePaneAction } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { useTerminalColors } from "./terminal";

/** The snapshot text on a Pane screen, larger than a tile's. */
const SCALE = 2;

/**
 * The Pane's last screen, larger, on the whole page under the top app bar, in the terminal's
 * background, and with `live` its live terminal over it. The snapshot shows until the terminal has
 * a screen, and again once the Pane has no Terminal Session.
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
  return (
    <View style={[styles.fill, { backgroundColor: terminal.background }]}>
      {/* TalkBack reads the live terminal, not the snapshot under it. */}
      <View
        style={[styles.fill, { paddingBottom: inset }]}
        importantForAccessibility={live ? "no-hide-descendants" : "auto"}
      >
        <ScreenHost>
          <Box modifiers={[fillMaxSize()]}>
            <PaneSnapshot
              screen={session.screens[pane.id] ?? kept}
              terminal={terminal}
              scale={SCALE}
            />
          </Box>
        </ScreenHost>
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

const styles = StyleSheet.create({
  fill: { flex: 1 },
});

PaneScreen satisfies typeof PaneScreenContract;
