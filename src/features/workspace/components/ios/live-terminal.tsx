import { Host } from "@expo/ui";
import { ProgressView } from "@expo/ui/swift-ui";
import { accessibilityLabel, controlSize, padding } from "@expo/ui/swift-ui/modifiers";
import { openBrowserAsync } from "expo-web-browser";
import { use, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { Centered, StateActions } from "@/features/home/components/ios/states/layout";
import { text as homeText } from "@/features/home/text";
import { Terminal, type TerminalHandle } from "@/modules/terminal";
import type { Workspace } from "@/shared/machines/model";
import { usePreferences } from "@/shared/preferences/provider";
import { useColors } from "@/shared/theme/colors";
import { secondary } from "@/shared/ui/ios/modifiers";
import { ActionButton, StateBody, StateIcon, StateTitle } from "@/shared/ui/ios/state";

import { BarInset, HeaderInset } from "../../frame-model";
import { useMenuControls, useTerminalCover } from "../../live-terminal-state";
import type { WorkspaceSession } from "../../session";
import { PAGE_TEXT_GAP, PAGE_TEXT_ROOM, PAGE_TEXT_SIDE } from "../../snapshot";
import { useTerminalColors } from "../../terminal";
import type { TerminalCover } from "../../terminal-state";
import { coverText, text as copy } from "../../text";

/**
 * A Pane's live terminal over its snapshot, on the whole page with its lines running on under the
 * bars, and its grid where the snapshot's text starts: `PAGE_TEXT_GAP` below the header and
 * `PAGE_TEXT_SIDE` in from the sides. It ends `PAGE_TEXT_ROOM` above the bar or the keyboard.
 * Mount one per Pane at a time: a second claim of the Pane on the same connection takes the first
 * one's place.
 *
 * A Pane with no shell shows why in its place, with its actions, and one whose terminal has been
 * connecting a while says so. Either takes the keyboard down: nothing typed would reach a shell.
 */
export function LiveTerminal({
  session,
  paneId,
  active,
  onClosePane,
}: {
  session: WorkspaceSession;
  paneId: string;
  active: boolean;
  /** Close Pane, absent while it cannot be asked for. */
  onClosePane: (() => void) | undefined;
}) {
  const colors = useTerminalColors();
  const { fontSize, privacy } = usePreferences();
  const bottom = use(BarInset);
  const top = use(HeaderInset);
  const terminal = useRef<TerminalHandle>(null);
  const cover = useTerminalCover(paneId);
  // The cover hides the upload's own controls, so it offers its Cancel.
  const [uploading, setUploading] = useState(false);
  const controls = useMenuControls(paneId, terminal);
  return (
    <>
      <Terminal
        // A Pane of its own: another Pane's held modifiers and keyboard do not carry over.
        key={`terminal/${paneId}`}
        ref={terminal}
        style={styles.terminal}
        machineId={session.machineId}
        workspaceId={session.workspaceId}
        paneId={paneId}
        colors={colors}
        fontSize={fontSize}
        inset={{
          horizontal: PAGE_TEXT_SIDE,
          vertical: PAGE_TEXT_ROOM,
          top,
          bottom,
          lead: PAGE_TEXT_GAP,
        }}
        active={active && cover.shown === null}
        keyboardLabel={copy.showKeyboard}
        cursorLabel={copy.cursor}
        pasteText={copy.pasteAlert}
        pasteTooLargeText={copy.pasteTooLargeAlert}
        copyFailedText={copy.copyFailedAlert}
        uploadText={copy.upload}
        clipboardReadText={copy.clipboardReadAlert}
        clipboard={{ writes: privacy.programsCopyText, reads: privacy.programsReadClipboard }}
        onOpenLink={({ nativeEvent }) => void openBrowserAsync(nativeEvent.url).catch(() => {})}
        onState={(event) => {
          cover.onState(event);
          controls.onState(event);
        }}
        onUnsent={cover.onUnsent}
        onUpload={({ nativeEvent }) => setUploading(nativeEvent.uploading)}
        onPasteboard={controls.onPasteboard}
      />
      {cover.shown !== null && (
        <Cover
          cover={cover.shown}
          missing={session.view.workspace.missing}
          onAction={
            cover.shown.kind === "connecting"
              ? () => void terminal.current?.retry()
              : cover.shown.starting
                ? undefined
                : () => void terminal.current?.start()
          }
          onClosePane={cover.shown.kind === "connecting" ? null : onClosePane}
          onCancelUpload={uploading ? () => void terminal.current?.cancelUpload() : null}
        />
      )}
    </>
  );
}

/** The Pane's state over its terminal, in the system's colors, where the Machine's state shows. */
function Cover({
  cover,
  missing,
  onAction,
  onClosePane,
  onCancelUpload,
}: {
  cover: TerminalCover;
  missing: Workspace["missing"];
  onAction: (() => void) | undefined;
  onClosePane: (() => void) | undefined | null;
  onCancelUpload: (() => void) | null;
}) {
  const colors = useColors();
  const bottom = use(BarInset);
  const { title, body, action } = coverText(cover, missing);
  const connecting = cover.kind === "connecting";
  return (
    // VoiceOver reads it alone, not the terminal and the snapshot it covers.
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}
      accessibilityViewIsModal
    >
      <Host style={[styles.fill, { marginBottom: bottom }]}>
        <Centered>
          {connecting ? (
            <ProgressView
              modifiers={[
                controlSize("large"),
                secondary,
                padding({ bottom: 16 }),
                accessibilityLabel(homeText.loading),
              ]}
            />
          ) : (
            <StateIcon
              systemName={cover.kind === "ended" ? "apple.terminal" : "folder.badge.questionmark"}
            />
          )}
          <StateTitle>{title}</StateTitle>
          {body !== undefined && <StateBody>{body}</StateBody>}
          <StateActions top={connecting ? 24 : 20}>
            <ActionButton label={action} onPress={onAction} prominent={!connecting} />
            {onClosePane !== null && <ActionButton label={copy.closePane} onPress={onClosePane} />}
            {onCancelUpload !== null && (
              <ActionButton label={copy.upload.cancel} onPress={onCancelUpload} />
            )}
          </StateActions>
        </Centered>
      </Host>
    </View>
  );
}

const styles = StyleSheet.create({
  terminal: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
  fill: { flex: 1 },
});
