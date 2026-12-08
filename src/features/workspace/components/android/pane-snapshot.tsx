import { Box, Text } from "@expo/ui/jetpack-compose";
import {
  align,
  alpha,
  background,
  fillMaxSize,
  padding,
  semantics,
} from "@expo/ui/jetpack-compose/modifiers";
import { use } from "react";
import { PixelRatio } from "react-native";

import { hiddenFromAccessibility } from "@/modules/compose-modifiers";
import { TerminalSnapshot } from "@/modules/terminal/jetpack-compose";
import type { PaneScreen } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";
import { useColors } from "@/shared/theme/colors";

import { BarInset, PageHeight } from "../../frame-model";
import {
  PAGE_TEXT_GAP,
  PAGE_TEXT_SIDE,
  pageGridHeight,
  paneTextScale,
  STATE_TEXT,
  TILE_TEXT,
} from "../../snapshot";
import { useTerminalFontSize } from "../../terminal";
import { sessionText } from "../../text";

/**
 * A Pane's last screen from the top-left, cropped where its frame ends, drawn as its live terminal
 * draws it on the page. On the `page`, under the top app bar, its rows lie where the live
 * terminal's grid has its rows, pixel for pixel; in a tile, it is that page made smaller, as the
 * mockups size a tile's text. A Pane with no screen says where its Terminal Session is instead, in
 * the middle. TalkBack reads its text, unless `hidden`.
 */
export function PaneSnapshot({
  screen,
  terminal,
  page = false,
  hidden = false,
}: {
  screen: PaneScreen | undefined;
  terminal: TerminalColors;
  page?: boolean;
  /** In a tile, whose Pane name speaks for it, TalkBack skips the text. */
  hidden?: boolean;
}) {
  const fontSize = useTerminalFontSize();
  const height = use(PageHeight);
  const bar = use(BarInset);
  // The top app bar's, which the lines fade into above the grid.
  const { background: header } = useColors();
  const scale = page ? 1 : paneTextScale(fontSize);
  const rows = screen?.rows ?? [];
  const state = screen !== undefined && rows.length === 0 ? sessionText(screen.session) : null;
  return (
    <Box
      modifiers={[
        fillMaxSize(),
        background(terminal.background),
        ...(hidden ? [hiddenFromAccessibility()] : []),
      ]}
    >
      {rows.length > 0 && screen !== undefined && (
        <TerminalSnapshot
          rows={rows}
          columns={screen.columns}
          colors={terminal}
          fontSize={fontSize}
          // On the pixels the live terminal lays its grid on.
          gridHeight={pageGridHeight(height, 0, bar, PixelRatio.roundToNearestPixel)}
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
          style={{ textAlign: "center", fontSize: (fontSize / scale) * STATE_TEXT.scale }}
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
