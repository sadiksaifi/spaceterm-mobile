import { Box, Text } from "@expo/ui/jetpack-compose";
import {
  align,
  alpha,
  background,
  clip,
  fillMaxSize,
  padding,
  Shapes,
} from "@expo/ui/jetpack-compose/modifiers";

import { absolutePadding, hiddenFromAccessibility } from "@/modules/compose-modifiers";
import type { PaneScreen } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";

import { runColors, SNAPSHOT_TEXT, STATE_TEXT, type SnapshotText } from "../../snapshot";
import { sessionText } from "../../text";

/** U+200E, which starts a paragraph left to right and draws nothing. */
const LEFT_TO_RIGHT = "‎";

/**
 * A Pane's last screen from the top-left, cropped where its frame ends, `scale` times the size
 * the mockups draw a tile's. A Pane with no screen says where its Terminal Session is instead, in
 * the middle. TalkBack reads its text, unless `hidden`.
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
  /** In a tile, whose Pane name speaks for it, TalkBack skips the text. */
  hidden?: boolean;
}) {
  // A terminal runs left to right in every language. A right-to-left layout gives each line a
  // right-to-left direction, so a left-to-right mark at either end of a line keeps a path or a
  // prompt in order and the prompt's arrow unmirrored.
  const lines =
    screen?.rows.flatMap((row, at) => [
      at === 0 ? LEFT_TO_RIGHT : `\n${LEFT_TO_RIGHT}`,
      ...row.map((run, index) => {
        const { foreground, background: fill } = runColors(run, terminal, true);
        return (
          <Text
            key={`${at}/${index}`}
            color={foreground}
            style={{
              fontWeight: run.bold ? "bold" : undefined,
              fontStyle: run.italic ? "italic" : undefined,
              textDecoration: run.underline
                ? "underline"
                : run.strikethrough
                  ? "lineThrough"
                  : undefined,
              background: fill ?? undefined,
            }}
          >
            {run.text}
          </Text>
        );
      }),
      LEFT_TO_RIGHT,
    ]) ?? [];
  const state = screen !== undefined && lines.length === 0 ? sessionText(screen.session) : null;
  return (
    <Box
      modifiers={[
        fillMaxSize(),
        clip(Shapes.Rectangle),
        background(terminal.background),
        ...(hidden ? [hiddenFromAccessibility()] : []),
      ]}
    >
      {lines.length > 0 && (
        <Text
          softWrap={false}
          overflow="clip"
          color={terminal.foreground}
          style={{
            textAlign: "left",
            fontFamily: "monospace",
            fontSize: text.size * scale,
            lineHeight: text.lineHeight * scale,
          }}
          // Only the top-left is inset, so the text is cut at the frame's own edges.
          modifiers={[
            fillMaxSize(),
            absolutePadding(text.horizontal * scale, text.vertical * scale, 0, 0),
          ]}
        >
          {lines}
        </Text>
      )}
      {state !== null && (
        <Text
          color={terminal.foreground}
          style={{ textAlign: "center", fontSize: text.size * scale * STATE_TEXT.scale }}
          modifiers={[
            align("center"),
            alpha(STATE_TEXT.opacity),
            padding(text.horizontal * scale, 0, text.horizontal * scale, 0),
          ]}
        >
          {state}
        </Text>
      )}
    </Box>
  );
}
