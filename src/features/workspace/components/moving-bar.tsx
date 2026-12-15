import { StyleSheet, Text, View } from "react-native";

/** Material's `titleSmall`, which a tile's name is set in on Android. */
const NAME = { fontSize: 14, lineHeight: 20, letterSpacing: 0.1 };
/** The space between the shell's leading edge and the name, as on the tile. */
const SIDE = 12;
/** Close's glyph on the tile: Material's `close` at 18 dp, whose arms are this long and thick. */
const ARM = { width: 14.85, height: 1.5 };

/**
 * The bar of a card on the move on Android, as its tile draws it at rest: the Pane's name, and
 * Close's glyph in the trailing corner. Plain views, which show in the frame they mount in: a
 * Compose host draws a few frames late, and the card would move without its name meanwhile. It
 * takes no touch and says nothing to TalkBack: the tile it leaves or lands on does.
 */
export function MovingBar({
  name,
  bar,
  lineHeight = NAME.lineHeight,
  closable,
  ink,
}: {
  name: string;
  bar: number;
  /** The line height the name is set at, in sp. */
  lineHeight?: number;
  closable: boolean;
  ink: { name: string; close: string };
}) {
  return (
    <View
      style={[styles.bar, { height: bar }]}
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
    >
      <Text
        numberOfLines={1}
        style={[styles.name, { lineHeight, color: ink.name, marginRight: closable ? 0 : SIDE }]}
      >
        {name}
      </Text>
      {closable && (
        <View style={[styles.close, { width: bar, height: bar }]}>
          <View style={[styles.arm, { backgroundColor: ink.close }, styles.down]} />
          <View style={[styles.arm, { backgroundColor: ink.close }, styles.up]} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", overflow: "hidden" },
  name: {
    flex: 1,
    marginLeft: SIDE,
    fontSize: NAME.fontSize,
    letterSpacing: NAME.letterSpacing,
    fontWeight: "500",
    includeFontPadding: false,
  },
  close: { alignItems: "center", justifyContent: "center" },
  arm: { position: "absolute", ...ARM },
  down: { transform: [{ rotate: "45deg" }] },
  up: { transform: [{ rotate: "-45deg" }] },
});
