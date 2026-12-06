import { type ComponentRef, use, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { KeyInput } from "@/modules/key-row";
import type { TerminalColors } from "@/shared/preferences/model";
import { TERMINAL_FONT } from "@/shared/theme/terminal-font";

import { BarInset, HeaderInset } from "../frame-model";
import { echoed } from "../key-echo";
import { text } from "../text";

/**
 * What takes a Pane's keys, over its screen between the bars: a tap raises the keyboard with the
 * key row while `active`. What the keys sent shows over the top until the screen has a terminal
 * to take them: see `echoText`.
 */
export function PaneKeys({
  pane,
  active,
  terminal,
}: {
  pane: string;
  active: boolean;
  terminal: TerminalColors;
}) {
  const [echo, setEcho] = useState({ pane, text: "" });
  const shown = echo.pane === pane ? echo.text : "";
  const inset = use(BarInset);
  const header = use(HeaderInset);
  return (
    <View style={[styles.keys, { top: header, bottom: inset }]}>
      <KeyInput
        // A Pane of its own: another Pane's held modifiers and keyboard do not carry over.
        key={pane}
        style={styles.fill}
        active={active}
        accessibilityLabel={text.showKeyboard}
        onSend={(bytes) =>
          setEcho((last) => ({ pane, text: echoed(last.pane === pane ? last.text : "", bytes) }))
        }
      />
      <KeyEcho echo={shown} terminal={terminal} />
    </View>
  );
}

/** The echo grows with the text size up to this much, and shows at most `LINES` lines of it. */
const LARGEST = 1.5;
const LINES = 3;
const LINE = 18;

/** What the keys sent, its latest lines. It shows once a key has been sent. */
function KeyEcho({ echo, terminal }: { echo: string; terminal: TerminalColors }) {
  const { fontScale } = useWindowDimensions();
  const lines = useRef<ComponentRef<typeof ScrollView>>(null);
  if (echo === "") return null;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.strip,
        { backgroundColor: terminal.background, borderColor: terminal.foreground },
      ]}
    >
      {/* Kept at its end, so lines past `LINES` go off the top. Text measures to fit the height it
      is given, so only a scroll view lets it run past. */}
      <ScrollView
        ref={lines}
        scrollEnabled={false}
        showsVerticalScrollIndicator={false}
        style={{ maxHeight: LINES * LINE * Math.min(fontScale, LARGEST) }}
        onContentSizeChange={() => lines.current?.scrollToEnd({ animated: false })}
      >
        <Text maxFontSizeMultiplier={LARGEST} style={[styles.text, { color: terminal.foreground }]}>
          {echo}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  keys: { position: "absolute", left: 0, right: 0 },
  fill: { flex: 1 },
  strip: {
    position: "absolute",
    top: 8,
    left: 12,
    right: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: {
    fontFamily: Platform.OS === "ios" ? TERMINAL_FONT.family : "monospace",
    fontSize: 13,
    lineHeight: LINE,
  },
});
