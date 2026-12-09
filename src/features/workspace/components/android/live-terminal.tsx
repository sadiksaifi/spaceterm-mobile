import folderOffIcon from "@expo/material-symbols/folder_off.xml";
import terminalIcon from "@expo/material-symbols/terminal.xml";
import { Button, LoadingIndicator, OutlinedButton, Text } from "@expo/ui/jetpack-compose";
import { padding } from "@expo/ui/jetpack-compose/modifiers";
import { openBrowserAsync } from "expo-web-browser";
import { use, useEffect, useRef, useState } from "react";
import { BackHandler, StyleSheet, View } from "react-native";

import { Terminal, type TerminalHandle } from "@/modules/terminal";
import type { Workspace } from "@/shared/machines/model";
import { usePreferences } from "@/shared/preferences/provider";
import { useColors } from "@/shared/theme/colors";
import { ScreenHost } from "@/shared/ui/android/screen-host";
import {
  Centered,
  StateActions,
  StateBody,
  StateTile,
  StateTitle,
} from "@/shared/ui/android/state";

import { BarInset, HeaderInset } from "../../frame-model";
import { useMenuControls, useTerminalCover } from "../../live-terminal-state";
import type { WorkspaceSession } from "../../session";
import { PAGE_TEXT_GAP, PAGE_TEXT_ROOM, PAGE_TEXT_SIDE } from "../../snapshot";
import { useTerminalColors } from "../../terminal";
import type { TerminalCover } from "../../terminal-state";
import { coverText, text as copy } from "../../text";

/**
 * A Pane's live terminal over its snapshot, on the whole page under the top app bar, with its grid
 * `PAGE_TEXT_GAP` below that bar, `PAGE_TEXT_ROOM` above the bar or the key row under it, and
 * `PAGE_TEXT_SIDE` in from the sides, where a Pane's snapshot on the page has its rows.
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
  // The top app bar's, which the lines fade into above the grid.
  const { background: header } = useColors();
  const { fontSize, privacy } = usePreferences();
  const bottom = use(BarInset);
  const top = use(HeaderInset);
  const terminal = useRef<TerminalHandle>(null);
  const cover = useTerminalCover(paneId);
  // The cover hides the upload's own controls, so it offers its Cancel.
  const [uploading, setUploading] = useState(false);
  const controls = useMenuControls(paneId, terminal);
  // Back clears a Selection, then closes Find, before it leaves the screen.
  const [back, setBack] = useState({ pane: paneId, takes: false });
  const takesBack = back.pane === paneId && back.takes;
  useEffect(() => {
    if (!takesBack) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      void terminal.current?.back();
      return true;
    });
    return () => subscription.remove();
  }, [takesBack]);
  return (
    <>
      {/* TalkBack reads the cover alone, not the terminal it covers. */}
      <View
        style={StyleSheet.absoluteFill}
        collapsable={false}
        importantForAccessibility={cover.shown === null ? "auto" : "no-hide-descendants"}
      >
        <Terminal
          // A Pane of its own: another Pane's held modifiers and keyboard do not carry over.
          key={`terminal/${paneId}`}
          ref={terminal}
          style={StyleSheet.absoluteFill}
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
          headerColor={typeof header === "string" ? header : undefined}
          active={active && cover.shown === null}
          keyboardLabel={copy.showKeyboard}
          cursorLabel={copy.cursor}
          terminalLabel={copy.terminal}
          pasteText={copy.pasteAlert}
          pasteTooLargeText={copy.pasteTooLargeAlert}
          copyTooLargeText={copy.copyTooLargeAlert}
          copyFailedText={copy.copyFailedAlert}
          uploadText={copy.upload}
          clipboardReadText={copy.clipboardReadAlert}
          clipboard={{ writes: privacy.programsCopyText, reads: privacy.programsReadClipboard }}
          // In a Custom Tab, over the app.
          onOpenLink={({ nativeEvent }) => void openBrowserAsync(nativeEvent.url).catch(() => {})}
          onState={(event) => {
            cover.onState(event);
            controls.onState(event);
          }}
          onUnsent={cover.onUnsent}
          onUpload={({ nativeEvent }) => setUploading(nativeEvent.uploading)}
          onPasteboard={controls.onPasteboard}
          onFind={controls.onFind}
          onTakesBack={({ nativeEvent }) => setBack({ pane: paneId, takes: nativeEvent.takes })}
        />
      </View>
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

/** The Pane's state over its terminal, in Material's colors, where the Machine's state shows. */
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
    <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
      <ScreenHost>
        <Centered bottom={bottom}>
          {connecting ? (
            // The title under it says what the shape means, and screen readers read it.
            <LoadingIndicator modifiers={[padding(0, 0, 0, 20)]} />
          ) : (
            <StateTile icon={cover.kind === "ended" ? terminalIcon : folderOffIcon} />
          )}
          <StateTitle>{title}</StateTitle>
          {body !== undefined && <StateBody>{body}</StateBody>}
          <StateActions>
            <Button onClick={onAction} enabled={!!onAction}>
              <Text>{action}</Text>
            </Button>
            {onClosePane !== null && (
              <OutlinedButton onClick={onClosePane} enabled={!!onClosePane}>
                <Text>{copy.closePane}</Text>
              </OutlinedButton>
            )}
            {onCancelUpload !== null && (
              <OutlinedButton onClick={onCancelUpload}>
                <Text>{copy.upload.cancel}</Text>
              </OutlinedButton>
            )}
          </StateActions>
        </Centered>
      </ScreenHost>
    </View>
  );
}
