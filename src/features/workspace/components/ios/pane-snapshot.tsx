import { Overlay, Rectangle, Text } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  clipped,
  font,
  foregroundStyle,
  multilineTextAlignment,
  padding,
} from "@expo/ui/swift-ui/modifiers";

import { TerminalSnapshot } from "@/modules/terminal";
import type { PaneScreen } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";

import {
  PAGE_TEXT_GAP,
  paneTextScale,
  STATE_TEXT,
  stateColor,
  TILE_TEXT,
  type SnapshotText,
} from "../../snapshot";
import { useTerminalFontSize } from "../../terminal";
import { sessionText } from "../../text";

/**
 * A Pane's last screen from the top-left, cropped where its frame ends, drawn as its live
 * terminal draws it on the page, `zoom` times smaller, then `scale` times larger: a tile draws at
 * its `cardZoom`, and the page at `paneTextScale` both ways, where it lines up with the live
 * terminal's grid. A Pane with no screen says where its Terminal Session is instead, in the
 * middle. VoiceOver reads its text, unless `hidden`.
 */
export function PaneSnapshot({
  screen,
  terminal,
  scale = 1,
  zoom,
  text = TILE_TEXT,
  hidden = false,
}: {
  screen: PaneScreen | undefined;
  terminal: TerminalColors;
  scale?: number;
  /** How many times larger than this snapshot before `scale` the page draws: `paneTextScale` unless given. */
  zoom?: number;
  /** The text's metrics before `scale`: a tile's unless given. */
  text?: SnapshotText;
  /** In a tile, whose Pane name speaks for it, VoiceOver skips the text. */
  hidden?: boolean;
}) {
  const fontSize = useTerminalFontSize();
  const part = (
    <Rectangle modifiers={[foregroundStyle({ type: "color", color: terminal.background })]} />
  );
  if (screen === undefined) return part;
  const size = text.size * scale;
  const { colors } = screen;
  // A live Session's screen, with no rows as one cleared, has its colors; a Session ended or not
  // started has neither.
  if (colors === null) {
    const state = sessionText(screen);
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
              foregroundStyle({ type: "color", color: stateColor(terminal) }),
              multilineTextAlignment("center"),
              padding({ horizontal: text.horizontal * scale }),
            ]}
          >
            {state.join("\n")}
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
      sourceColumns={screen.sourceColumns}
      screenColors={colors}
      colors={terminal}
      fontSize={fontSize}
      scale={(zoom ?? paneTextScale(fontSize)) / scale}
      // On the page a full-width first row colors up to the header; in a tile, which has a
      // `zoom` of its own, all the room above it.
      inset={{
        top: text.vertical * scale,
        left: text.horizontal * scale,
        lead: zoom === undefined ? PAGE_TEXT_GAP : undefined,
      }}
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
