import { Box } from "@expo/ui/jetpack-compose";
import { fillMaxSize } from "@expo/ui/jetpack-compose/modifiers";
import { use, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import type { Pane, PaneScreen as Screen } from "@/shared/machines/model";
import { ScreenHost } from "@/shared/ui/android/screen-host";

import { LiveTerminal } from "./components/android/live-terminal";
import { PaneSnapshot } from "./components/android/pane-snapshot";
import { BarInset, closePaneAction } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { useTerminalColors } from "./terminal";

/**
 * The Pane's last screen on the whole page under the top app bar, lined up with the live
 * terminal's grid, in the terminal's background, and with `live` its live terminal over it. The
 * snapshot shows until the terminal has a screen, and again once the Pane has no Terminal Session.
 *
 * Compose draws the snapshot a few frames after the screen mounts. A screen that comes in `over`
 * the same page, as the card that grew into it, is clear until then, so that page shows through
 * it and no frame shows the background alone.
 */
export default function PaneScreen({
  session,
  pane,
  kept,
  live = false,
  keys = false,
  over = false,
}: {
  session: WorkspaceSession;
  pane: Pane;
  kept?: Screen;
  live?: boolean;
  keys?: boolean;
  over?: boolean;
}) {
  const terminal = useTerminalColors();
  const inset = use(BarInset);
  const [drawn, setDrawn] = useState(!over);
  useEffect(() => {
    if (drawn) return;
    let left = DRAWS_IN;
    let frame = requestAnimationFrame(function next() {
      left -= 1;
      if (left === 0) setDrawn(true);
      else frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [drawn]);
  return (
    <View style={[styles.fill, drawn && { backgroundColor: terminal.background }]}>
      {/* TalkBack reads the live terminal, not the snapshot under it. */}
      <View
        style={[styles.fill, { paddingBottom: inset }]}
        importantForAccessibility={live ? "no-hide-descendants" : "auto"}
      >
        <ScreenHost>
          <Box modifiers={[fillMaxSize()]}>
            <PaneSnapshot screen={session.screens[pane.id] ?? kept} terminal={terminal} page />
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

/** How many frames after it mounts the snapshot has drawn by. */
const DRAWS_IN = 4;

const styles = StyleSheet.create({
  fill: { flex: 1 },
});

PaneScreen satisfies typeof PaneScreenContract;
