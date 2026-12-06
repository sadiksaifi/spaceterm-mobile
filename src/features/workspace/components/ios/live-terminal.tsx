import { use } from "react";
import { StyleSheet } from "react-native";

import { Terminal } from "@/modules/terminal";
import { usePreferences } from "@/shared/preferences/provider";

import { BarInset, HeaderInset } from "../../frame-model";
import type { WorkspaceSession } from "../../session";
import type { SnapshotText } from "../../snapshot";
import { useTerminalColors } from "../../terminal";
import { text as copy } from "../../text";

/**
 * A Pane's live terminal between the bars, over its snapshot, with its grid where the snapshot's
 * text starts: `text` times `scale`. Mount one per Pane at a time: a second claim of the Pane on
 * the same connection takes the first one's place.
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
      style={[styles.terminal, { top, bottom }]}
      machineId={session.machineId}
      workspaceId={session.workspaceId}
      paneId={paneId}
      colors={colors}
      fontSize={fontSize}
      inset={{ horizontal: text.horizontal * scale, vertical: text.vertical * scale }}
      active={active}
      keyboardLabel={copy.showKeyboard}
      pasteText={copy.paste}
    />
  );
}

const styles = StyleSheet.create({
  terminal: { position: "absolute", left: 0, right: 0 },
});
