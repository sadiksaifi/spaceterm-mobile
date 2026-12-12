import { Box, Text } from "@expo/ui/jetpack-compose";
import {
  align,
  alpha,
  background,
  fillMaxSize,
  padding,
  semantics,
} from "@expo/ui/jetpack-compose/modifiers";

import { hiddenFromAccessibility } from "@/modules/compose-modifiers";
import { TerminalSnapshot } from "@/modules/terminal/jetpack-compose";
import type { PaneScreen } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";
import { useColors } from "@/shared/theme/colors";

import { PAGE_TEXT_GAP, PAGE_TEXT_SIDE, largestZoom, STATE_TEXT, TILE_TEXT } from "../../snapshot";
import { useTerminalFontSize } from "../../terminal";
import { sessionText } from "../../text";

/**
 * A Pane's last screen from the top-left, cropped where its frame ends, drawn as its live terminal
 * draws it on the page. On the `page`, under the top app bar, its rows lie where the live
 * terminal's grid has its rows, pixel for pixel; in a tile, it is that page made `zoom` times
 * smaller, its `cardZoom`. A Pane with no screen says where its Terminal Session is instead, in
 * the middle. TalkBack reads its text, unless `hidden`.
 */
export function PaneSnapshot({
  screen,
  terminal,
  page = false,
  zoom,
  hidden = false,
}: {
  screen: PaneScreen | undefined;
  terminal: TerminalColors;
  page?: boolean;
  /** In a tile, how many times larger the page draws: `largestZoom` unless given. */
  zoom?: number;
  /** In a tile, whose Pane name speaks for it, TalkBack skips the text. */
  hidden?: boolean;
}) {
  const fontSize = useTerminalFontSize();
  // The top app bar's, which the lines fade into above the grid.
  const { background: header } = useColors();
  const scale = page ? 1 : (zoom ?? largestZoom(fontSize));
  const rows = screen?.rows ?? [];
  // A live Session's screen, with no rows as one cleared, has its colors; a Session ended or not
  // started has neither.
  const state = screen !== undefined && screen.colors === null ? sessionText(screen.session) : null;
  return (
    <Box
      modifiers={[
        fillMaxSize(),
        background(terminal.background),
        ...(hidden ? [hiddenFromAccessibility()] : []),
      ]}
    >
      {screen?.colors != null && (
        <TerminalSnapshot
          rows={rows}
          columns={screen.columns}
          sourceColumns={screen.sourceColumns}
          screenColors={screen.colors}
          colors={terminal}
          fontSize={fontSize}
          scale={scale}
          inset={
            page
              ? { top: PAGE_TEXT_GAP, left: PAGE_TEXT_SIDE }
              : { top: TILE_TEXT.vertical, left: TILE_TEXT.horizontal }
          }
          fade={page && typeof header === "string" ? header : undefined}
          modifiers={[
            fillMaxSize(),
            ...(hidden ? [] : [semantics({ contentDescription: screenText(screen) })]),
          ]}
        />
      )}
      {state !== null && (
        <Text
          color={terminal.foreground}
          style={{
            textAlign: "center",
            fontSize: (page ? fontSize : TILE_TEXT.size) * STATE_TEXT.scale,
          }}
          modifiers={[
            align("center"),
            alpha(STATE_TEXT.opacity),
            padding(TILE_TEXT.horizontal, 0, TILE_TEXT.horizontal, 0),
          ]}
        >
          {state}
        </Text>
      )}
    </Box>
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
