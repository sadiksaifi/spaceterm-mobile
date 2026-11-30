import { Box } from "@expo/ui/jetpack-compose";
import { clip, fillMaxSize, Shapes } from "@expo/ui/jetpack-compose/modifiers";
import { use } from "react";
import { StyleSheet, View } from "react-native";

import type { Pane } from "@/shared/machines/model";
import { useColors } from "@/shared/theme/colors";
import { ScreenHost } from "@/shared/ui/android/screen-host";

import { CANVAS } from "./canvas";
import { PaneSnapshot } from "./components/android/pane-snapshot";
import { BarInset } from "./frame-model";
import type PaneScreenContract from "./pane-screen";
import type { WorkspaceSession } from "./session";
import { useTerminalColors } from "./terminal";

const CORNER = 16;
/** The snapshot text on a Pane screen, larger than a tile's. */
const SCALE = 2;

/** The Pane's last screen, larger, filling the space between the bars. */
export default function PaneScreen({ session, pane }: { session: WorkspaceSession; pane: Pane }) {
  const colors = useColors();
  const terminal = useTerminalColors();
  const inset = use(BarInset);
  return (
    <View style={[styles.fill, { paddingBottom: inset + 8, backgroundColor: colors.background }]}>
      <ScreenHost>
        <Box modifiers={[fillMaxSize(), clip(Shapes.RoundedCorner(CORNER))]}>
          <PaneSnapshot screen={session.screens[pane.id]} terminal={terminal} scale={SCALE} />
        </Box>
      </ScreenHost>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, paddingHorizontal: CANVAS.side, paddingTop: 8 },
});

PaneScreen satisfies typeof PaneScreenContract;
