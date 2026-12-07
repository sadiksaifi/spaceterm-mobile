import { Host } from "@expo/ui";
import { ProgressView } from "@expo/ui/swift-ui";
import { accessibilityLabel, controlSize, padding } from "@expo/ui/swift-ui/modifiers";
import { openBrowserAsync } from "expo-web-browser";
import { use, useEffect, useRef, useState, type RefObject } from "react";
import { StyleSheet, View } from "react-native";

import { Centered, StateActions } from "@/features/home/components/ios/states/layout";
import { text as homeText } from "@/features/home/text";
import { Terminal, type TerminalHandle, type TerminalState } from "@/modules/terminal";
import type { Workspace } from "@/shared/machines/model";
import { usePreferences } from "@/shared/preferences/provider";
import { useColors } from "@/shared/theme/colors";
import { secondary } from "@/shared/ui/ios/modifiers";
import { ActionButton, StateBody, StateIcon, StateTitle } from "@/shared/ui/ios/state";

import { BarInset, HeaderInset, LiveTerminals } from "../../frame-model";
import type { WorkspaceSession } from "../../session";
import { PAGE_TEXT_GAP, PAGE_TEXT_ROOM, PAGE_TEXT_SIDE } from "../../snapshot";
import { useTerminalColors } from "../../terminal";
import {
  coverDue,
  NO_WATCH,
  terminalCover,
  typedUnsent,
  watched,
  type TerminalCover,
} from "../../terminal-state";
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
        clipboardReadText={copy.clipboardReadAlert}
        clipboard={{ writes: privacy.programsCopyText, reads: privacy.programsReadClipboard }}
        openLinkTitle={copy.openLink}
        onOpenLink={({ nativeEvent }) => void openBrowserAsync(nativeEvent.url).catch(() => {})}
        onState={(event) => {
          cover.onState(event);
          controls.onState(event);
        }}
        onUnsent={cover.onUnsent}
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
        />
      )}
    </>
  );
}

/**
 * Gives the header's More menu Paste and Find on the terminal of `paneId`, `terminal`, with what
 * they need: whether its Terminal Session is live and the pasteboard has text.
 */
function useMenuControls(paneId: string, terminal: RefObject<TerminalHandle | null>) {
  const register = use(LiveTerminals);
  const [live, setLive] = useState({ pane: paneId, live: false });
  const [pasteable, setPasteable] = useState(false);
  const isLive = live.pane === paneId && live.live;
  useEffect(() => {
    register(paneId, {
      live: isLive,
      pasteable,
      paste: () => void terminal.current?.paste(),
      find: () => void terminal.current?.find(),
    });
    return () => register(paneId, null);
  }, [register, paneId, isLive, pasteable, terminal]);
  return {
    onState: ({ nativeEvent }: { nativeEvent: TerminalState }) =>
      setLive({ pane: paneId, live: nativeEvent.state === "live" }),
    onPasteboard: ({ nativeEvent }: { nativeEvent: { text: boolean } }) =>
      setPasteable(nativeEvent.text),
  };
}

/** What covers the terminal of `paneId` now, and the terminal's events that change it. */
function useTerminalCover(paneId: string) {
  const [watch, setWatch] = useState({ pane: paneId, watch: NO_WATCH });
  const [now, setNow] = useState(0);
  const current = watch.pane === paneId ? watch.watch : NO_WATCH;
  const due = coverDue(current, now);
  useEffect(() => {
    if (due === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due]);
  return {
    shown: terminalCover(current, now),
    onState: ({ nativeEvent }: { nativeEvent: TerminalState }) => {
      const at = Date.now();
      setNow(at);
      setWatch((last) => ({
        pane: paneId,
        watch: watched(last.pane === paneId ? last.watch : NO_WATCH, nativeEvent, at),
      }));
    },
    onUnsent: () =>
      setWatch((last) =>
        last.pane === paneId ? { ...last, watch: typedUnsent(last.watch) } : last,
      ),
  };
}

/** The Pane's state over its terminal, in the system's colors, where the Machine's state shows. */
function Cover({
  cover,
  missing,
  onAction,
  onClosePane,
}: {
  cover: TerminalCover;
  missing: Workspace["missing"];
  onAction: (() => void) | undefined;
  onClosePane: (() => void) | undefined | null;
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
