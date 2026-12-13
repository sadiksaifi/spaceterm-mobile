import addIcon from "@expo/material-symbols/add.xml";
import closeIcon from "@expo/material-symbols/close.xml";
import {
  Box,
  Column,
  DropdownMenu,
  DropdownMenuItem,
  FilledTonalIconButton,
  Icon,
  Text,
  useMaterialColors,
} from "@expo/ui/jetpack-compose";
import {
  align,
  alpha,
  background,
  clip,
  combinedClickable,
  defaultMinSize,
  fillMaxSize,
  fillMaxWidth,
  height,
  offset,
  padding,
  semantics,
  Shapes,
  size,
  width,
} from "@expo/ui/jetpack-compose/modifiers";
import { useNavigation, useRouter } from "expo-router";
import { use, useState } from "react";
import { StyleSheet, View } from "react-native";

import { roundedBorder } from "@/modules/compose-modifiers";
import type { Pane } from "@/shared/machines/model";
import { useColors } from "@/shared/theme/colors";
import { ScreenHost } from "@/shared/ui/android/screen-host";

import { CanvasView, splitHalf, type TileProps } from "./components/canvas-view";
import { LiveTerminal } from "./components/android/live-terminal";
import { PaneSnapshot } from "./components/android/pane-snapshot";
import { BarInset, closePaneAction } from "./frame-model";
import { paneOpener } from "./open-pane";
import { PANE_NAME_SIDE, PANE_NAME_TYPOGRAPHY } from "./pane-name.android";
import type ScreenContract from "./screen";
import type { WorkspaceSession } from "./session";
import { cardZoom } from "./snapshot";
import { usePageCell, useTerminalColors, useTerminalFontSize } from "./terminal";
import { spokenSession, text } from "./text";

/** The tile's metrics from the mockups. */
const CORNER = 16;
const CLOSE_SIZE = 32;
const CLOSE_INSET = 6;
/** The space between the snapshot and the name under it. */
const NAME_GAP = 6;
const MENU_CORNER = 16;
const MENU_ELEVATION = 3;
const MENU_WIDTH = 196;

/**
 * The selected Tab: a Tab of one Pane as its snapshot, filling the space between the bars, or a
 * Tab of several as the canvas of their tiles. The frame covers both with the Machine's state
 * while it is not connected. With `live`, a Tab of one Pane shows its live terminal over its
 * snapshot and takes its keys here, as its Pane's screen would.
 */
export default function CanvasScreen({
  session,
  live = false,
  keys = false,
}: {
  session: WorkspaceSession;
  live?: boolean;
  keys?: boolean;
}) {
  const { tab, only } = session;
  const inset = use(BarInset);
  const terminal = useTerminalColors();
  const router = useRouter();
  const navigation = useNavigation();
  // One Pane screen above the canvas, whatever taps come before it is up: see `paneOpener`.
  const [opens] = useState(paneOpener);
  const open = (pane: Pane) => {
    if (opens(navigation.isFocused(), navigation.getState())) router.push(session.paneHref(pane));
  };
  if (tab === null) return <View style={styles.fill} />;
  if (only !== null) {
    return (
      // The whole page under the top app bar, in the terminal's background.
      <View style={[styles.fill, { backgroundColor: terminal.background }]}>
        {/* TalkBack reads the live terminal, not the snapshot under it. */}
        <View
          style={[styles.fill, { paddingBottom: inset }]}
          importantForAccessibility={live ? "no-hide-descendants" : "auto"}
        >
          <ScreenHost>
            <Box modifiers={[fillMaxSize()]}>
              <PaneSnapshot screen={session.screens[only.id]} terminal={terminal} page />
            </Box>
          </ScreenHost>
        </View>
        {live && (
          <LiveTerminal
            session={session}
            paneId={only.id}
            active={keys}
            onClosePane={closePaneAction(session, only)}
          />
        )}
      </View>
    );
  }
  return (
    <CanvasView
      key={tab.id}
      tab={tab}
      covered={session.settled}
      onEmpty={() => session.pickSplit(null)}
      onBand={session.bandShown}
      onShown={session.tilesShown}
      renderTile={(props) => <Tile {...props} session={session} onOpen={open} />}
    />
  );
}

/**
 * A Pane's tile: its snapshot, with Close at the top end and its name under it. A tap opens the
 * Pane's screen; touch and hold for Split right and Split down. While a split waits for its Pane,
 * the half the new Pane takes shows over each tile, and a tap splits that Pane.
 */
function Tile({
  tile,
  snapshotHeight,
  nameLineHeight,
  nameHidden,
  session,
  onOpen,
}: TileProps & { session: WorkspaceSession; onOpen: (pane: Pane) => void }) {
  const { pane } = tile;
  const { tab, commands, picking } = session;
  const colors = useColors();
  const material = useMaterialColors();
  const terminal = useTerminalColors();
  const fontSize = useTerminalFontSize();
  // The Pane's text covers the tile, as large as it goes: see `cardZoom`.
  const zoom = cardZoom(
    { width: tile.width, height: snapshotHeight },
    session.screens[pane.id],
    usePageCell(fontSize),
    fontSize,
  );
  const [held, setHeld] = useState(false);
  const closing = commands.closing(pane.id);
  const splits = session.canSplit(pane);
  const half = picking === null || !splits ? null : splitHalf(picking, tile.width, snapshotHeight);
  // While a split waits for its Pane, the tile has no Close.
  const closable = picking === null;
  const item = (label: string, onPress: () => void) => (
    <DropdownMenuItem
      key={label}
      enabled={splits}
      modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
      onClick={() => {
        setHeld(false);
        onPress();
      }}
    >
      <DropdownMenuItem.Text>
        <Text>{label}</Text>
      </DropdownMenuItem.Text>
    </DropdownMenuItem>
  );

  return (
    <ScreenHost>
      <Column modifiers={[fillMaxSize()]}>
        <DropdownMenu
          expanded={held}
          onDismissRequest={() => setHeld(false)}
          color={material.surfaceContainerHigh}
          cornerRadius={MENU_CORNER}
          shadowElevation={MENU_ELEVATION}
        >
          <DropdownMenu.Trigger>
            <Box
              modifiers={[
                fillMaxWidth(),
                height(snapshotHeight),
                clip(Shapes.RoundedCorner(CORNER)),
                roundedBorder(1, colors.separator, CORNER),
                combinedClickable({
                  onClick:
                    picking !== null ? () => session.split(pane, picking) : () => onOpen(pane),
                  onLongClick: picking === null ? () => setHeld(true) : undefined,
                }),
                // TalkBack names the tile by its Pane, then says what it shows in place of a
                // screen; the snapshot is hidden from it, and the name under the tile is a
                // sibling. Close keeps its own label.
                semantics({
                  contentDescription: [pane.name, spokenSession(session.screens[pane.id])]
                    .filter((part) => part !== undefined)
                    .join(", "),
                }),
              ]}
            >
              <PaneSnapshot
                screen={session.screens[pane.id]}
                terminal={terminal}
                zoom={zoom}
                hidden
                clear={closable ? CLOSE_INSET + CLOSE_SIZE : undefined}
              />
              {half !== null && (
                <Box
                  modifiers={[
                    offset(half.x, half.y),
                    size(half.width, half.height),
                    clip(Shapes.RoundedCorner(CORNER)),
                    background(translucent(material.primary, 0x38)),
                  ]}
                />
              )}
              {half !== null && (
                <Box
                  contentAlignment="center"
                  modifiers={[
                    offset(half.x, half.y),
                    size(half.width, half.height),
                    roundedBorder(2, material.primary, CORNER),
                  ]}
                >
                  <Icon
                    source={addIcon}
                    tint={material.primary}
                    contentDescription={undefined}
                    modifiers={[size(28, 28)]}
                  />
                </Box>
              )}
              {closable && (
                <FilledTonalIconButton
                  enabled={!closing}
                  onClick={() => tab && commands.closePane(tab, pane)}
                  modifiers={[
                    align("topEnd"),
                    padding(0, CLOSE_INSET, CLOSE_INSET, 0),
                    size(CLOSE_SIZE, CLOSE_SIZE),
                  ]}
                >
                  <Icon
                    source={closeIcon}
                    contentDescription={`${text.closePane}, ${pane.name}`}
                    modifiers={[size(18, 18)]}
                  />
                </FilledTonalIconButton>
              )}
            </Box>
          </DropdownMenu.Trigger>
          <DropdownMenu.Items>
            {item(text.splitRight, () => session.split(pane, "right"))}
            {item(text.splitDown, () => session.split(pane, "down"))}
          </DropdownMenu.Items>
        </DropdownMenu>
        {/* Every name is set at the line height that holds the tallest line's fonts, and the
            canvas makes room for that line. The name is clipped to this space, its band, so a
            glyph drawn past its font's own line never reaches the card below. */}
        <Box
          modifiers={[
            width(tile.width),
            height(tile.height - snapshotHeight),
            clip(Shapes.Rectangle),
          ]}
        >
          <Text
            maxLines={1}
            overflow="ellipsis"
            style={{ typography: PANE_NAME_TYPOGRAPHY, lineHeight: nameLineHeight }}
            modifiers={[
              fillMaxWidth(),
              padding(PANE_NAME_SIDE, NAME_GAP, PANE_NAME_SIDE, 0),
              alpha(nameHidden ? 0 : 1),
            ]}
          >
            {pane.name}
          </Text>
        </Box>
      </Column>
    </ScreenHost>
  );
}

/** `color`, `#rrggbb` or `#rrggbbaa`, at `alpha` out of 255. */
function translucent(color: string, alpha: number): string {
  return `${color.slice(0, 7)}${alpha.toString(16).padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});

CanvasScreen satisfies typeof ScreenContract;
