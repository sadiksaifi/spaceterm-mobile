import { Overlay, Rectangle, Text } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  bold,
  clipped,
  fixedSize,
  font,
  foregroundStyle,
  italic,
  lineSpacing,
  multilineTextAlignment,
  opacity,
  padding,
  strikethrough,
  underline,
} from "@expo/ui/swift-ui/modifiers";

import type { PaneScreen } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";
import { TERMINAL_FONT } from "@/shared/theme/terminal-font";

import { runColors, SNAPSHOT_TEXT, STATE_TEXT, type SnapshotText } from "../../snapshot";
import { sessionText } from "../../text";

/**
 * A Pane's last screen from the top-left, cropped where its frame ends, `scale` times the size
 * the mockups draw a tile's. A Pane with no screen says where its Terminal Session is instead, in
 * the middle. VoiceOver reads its text, unless `hidden`. SwiftUI draws no background behind part
 * of a text, so a filled run takes its fill as its text color.
 */
export function PaneSnapshot({
  screen,
  terminal,
  scale = 1,
  text = SNAPSHOT_TEXT,
  hidden = false,
}: {
  screen: PaneScreen | undefined;
  terminal: TerminalColors;
  scale?: number;
  /** The text's metrics before `scale`: a Home card's unless given. */
  text?: SnapshotText;
  /** In a tile, whose Pane name speaks for it, VoiceOver skips the text. */
  hidden?: boolean;
}) {
  const part = (
    <Rectangle modifiers={[foregroundStyle({ type: "color", color: terminal.background })]} />
  );
  if (screen === undefined) return part;
  const size = text.size * scale;
  if (screen.rows.length === 0) {
    const state = sessionText(screen.session);
    if (state === null) return part;
    // Keyed apart from the screen below: a native text that goes from a string to runs keeps its
    // string and its modifiers, and would say the state in front of the screen's first line.
    return (
      <Overlay
        key="state"
        alignment="center"
        modifiers={[clipped(), ...(hidden ? [accessibilityHidden()] : [])]}
      >
        {part}
        <Overlay.Content>
          <Text
            modifiers={[
              font({ size: size * STATE_TEXT.scale }),
              foregroundStyle({ type: "color", color: terminal.foreground }),
              opacity(STATE_TEXT.opacity),
              multilineTextAlignment("center"),
              padding({ horizontal: text.horizontal * scale }),
            ]}
          >
            {state}
          </Text>
        </Overlay.Content>
      </Overlay>
    );
  }
  const lines = screen.rows.flatMap((row, at) => [
    ...(at === 0 ? [] : [<Text key={`${at}`}>{"\n"}</Text>]),
    ...row.map((run, index) => (
      <Text
        key={`${at}/${index}`}
        modifiers={[
          foregroundStyle({ type: "color", color: runColors(run, terminal, false).foreground }),
          ...(run.bold ? [bold()] : []),
          ...(run.italic ? [italic()] : []),
          ...(run.underline ? [underline({ isActive: true, pattern: "solid" })] : []),
          ...(run.strikethrough ? [strikethrough({ isActive: true, pattern: "solid" })] : []),
        ]}
      >
        {run.text}
      </Text>
    )),
  ]);
  // The text overlays the part from its top-left and is cut where the part ends.
  return (
    <Overlay
      key="screen"
      alignment="topLeading"
      modifiers={[clipped(), ...(hidden ? [accessibilityHidden()] : [])]}
    >
      {part}
      <Overlay.Content>
        <Text
          modifiers={[
            font({ size, family: TERMINAL_FONT.family }),
            // The space between lines that makes up the mockups' line height.
            lineSpacing((text.lineHeight - text.size * TERMINAL_FONT.lineHeight) * scale),
            fixedSize({ horizontal: true, vertical: true }),
            padding({
              vertical: text.vertical * scale,
              horizontal: text.horizontal * scale,
            }),
          ]}
        >
          {lines}
        </Text>
      </Overlay.Content>
    </Overlay>
  );
}
