import { Box } from "@expo/ui/jetpack-compose";
import { fillMaxSize } from "@expo/ui/jetpack-compose/modifiers";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import type { Pane, PaneScreen as Screen } from "@/shared/machines/model";
import { ScreenHost } from "@/shared/ui/android/screen-host";

import { PaneSnapshot } from "./components/android/pane-snapshot";
import { PaneKeys } from "./components/pane-keys";
import { BarInset } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { useTerminalColors } from "./terminal";

/** The snapshot text on a Pane screen, larger than a tile's. */
const SCALE = 2;

/**
 * The Pane's last screen, larger, on the whole page under the top app bar, in the terminal's
 * background. With `keys`, a tap raises the keyboard with the key row.
 */
export default function PaneScreen({
  session,
  pane,
  kept,
  keys = false,
}: {
  session: WorkspaceSession;
  pane: Pane;
  kept?: Screen;
  /** Android has no live terminal yet. */
  live?: boolean;
  keys?: boolean;
}) {
  const terminal = useTerminalColors();
  const inset = use(BarInset);
  return (
    <View style={[styles.fill, { paddingBottom: inset, backgroundColor: terminal.background }]}>
      <ScreenHost>
        <Box modifiers={[fillMaxSize()]}>
          <PaneSnapshot
            screen={session.screens[pane.id] ?? kept}
            terminal={terminal}
            scale={SCALE}
          />
        </Box>
      </ScreenHost>
      <PaneKeys pane={pane.id} active={keys} terminal={terminal} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});

PaneScreen satisfies typeof PaneScreenContract;
