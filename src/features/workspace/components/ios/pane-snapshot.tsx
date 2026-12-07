import { Overlay, Rectangle, Text } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  clipped,
  font,
  foregroundStyle,
  multilineTextAlignment,
  opacity,
  padding,
} from "@expo/ui/swift-ui/modifiers";
import { use } from "react";
import { useWindowDimensions } from "react-native";

import { TerminalSnapshot } from "@/modules/terminal";
import type { PaneScreen } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";

import { BarInset, HeaderInset } from "../../frame-model";
import {
  pageGridHeight,
  paneTextScale,
  SNAPSHOT_TEXT,
  STATE_TEXT,
  type SnapshotText,
} from "../../snapshot";
import { useTerminalFontSize } from "../../terminal";
import { sessionText } from "../../text";

/**
 * A Pane's last screen from the top-left, cropped where its frame ends, drawn as its live
 * terminal draws it on the page and `scale` times the size the mockups draw a tile's: at
 * `paneTextScale`, on the page, it lines up with the live terminal's grid. A Pane with no screen
 * says where its Terminal Session is instead, in the middle. VoiceOver reads its text, unless
 * `hidden`.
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
  const fontSize = useTerminalFontSize();
  const { height } = useWindowDimensions();
  const header = use(HeaderInset);
  const bar = use(BarInset);
  const part = (
    <Rectangle modifiers={[foregroundStyle({ type: "color", color: terminal.background })]} />
  );
  if (screen === undefined) return part;
  const size = text.size * scale;
  if (screen.rows.length === 0) {
    const state = sessionText(screen.session);
    if (state === null) return part;
    // Keyed apart from the screen below, so the state never shows in its place.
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
  return (
    <TerminalSnapshot
      key="screen"
      rows={screen.rows}
      columns={screen.columns}
      colors={terminal}
      fontSize={fontSize}
      gridHeight={pageGridHeight(height, header, bar)}
      // The page is `paneTextScale` times a tile's size.
      scale={paneTextScale(fontSize) / scale}
      inset={{ top: text.vertical * scale, left: text.horizontal * scale }}
      modifiers={[hidden ? accessibilityHidden() : accessibilityLabel(screenText(screen))]}
    />
  );
}

/** The screen's text, a line to a row, without the blank space after it. */
function screenText(screen: PaneScreen) {
  return screen.rows
    .map((row) =>
      row
        .map((run) => run.text)
        .join("")
        .trimEnd(),
    )
    .join("\n")
    .trimEnd();
}
