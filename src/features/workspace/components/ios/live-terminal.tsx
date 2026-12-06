import { use } from "react";
import { StyleSheet } from "react-native";

import { Terminal } from "@/modules/terminal";
import { usePreferences } from "@/shared/preferences/provider";

import { BarInset, HeaderInset } from "../../frame-model";
import type { WorkspaceSession } from "../../session";
import { PAGE_TEXT_GAP, PAGE_TEXT_ROOM, type SnapshotText } from "../../snapshot";
import { useTerminalColors } from "../../terminal";
import { text as copy } from "../../text";

/**
 * A Pane's live terminal over its snapshot, on the whole page with its lines running on under the
 * bars, and its grid where the snapshot's text starts: `PAGE_TEXT_GAP` below the header and `text`
 * times `scale` in from the sides. It ends `PAGE_TEXT_ROOM` above the bar or the keyboard. Mount one per Pane at
 * a time: a second claim of the Pane on the same connection takes the first one's place.
 */
export function LiveTerminal({
  session,
  paneId,
  text,
  scale,
  active,
}: {
  session: WorkspaceSession;
  paneId: string;
  text: SnapshotText;
  scale: number;
  active: boolean;
}) {
  const colors = useTerminalColors();
  const { fontSize } = usePreferences();
  const bottom = use(BarInset);
  const top = use(HeaderInset);
  return (
    <Terminal
      // A Pane of its own: another Pane's held modifiers and keyboard do not carry over.
      key={`terminal/${paneId}`}
      style={styles.terminal}
      machineId={session.machineId}
      workspaceId={session.workspaceId}
      paneId={paneId}
      colors={colors}
      fontSize={fontSize}
      inset={{
        horizontal: text.horizontal * scale,
        vertical: PAGE_TEXT_ROOM,
        top,
        bottom,
        lead: PAGE_TEXT_GAP,
      }}
      active={active}
      keyboardLabel={copy.showKeyboard}
      pasteText={copy.paste}
    />
  );
}

const styles = StyleSheet.create({
  terminal: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
});
