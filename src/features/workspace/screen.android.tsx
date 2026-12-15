import addIcon from "@expo/material-symbols/add.xml";
import closeIcon from "@expo/material-symbols/close.xml";
import {
  Box,
  Column,
  DropdownMenu,
  DropdownMenuItem,
  Icon,
  IconButton,
  Row,
  Text,
  useMaterialColors,
} from "@expo/ui/jetpack-compose";
import {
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
  weight,
} from "@expo/ui/jetpack-compose/modifiers";
import { use, useEffect, useLayoutEffect, useRef, useState, type ComponentRef } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { hiddenFromAccessibility, roundedBorder } from "@/modules/compose-modifiers";
import { useColors } from "@/shared/theme/colors";
import { ScreenHost } from "@/shared/ui/android/screen-host";

import {
  OPENED_AT,
  placeOf,
  useCardGrowth,
  useZooming,
  type Growing,
  type Opening,
} from "./card-growth";
import { CanvasView, splitHalf, type TileProps } from "./components/canvas-view";
import { LiveTerminal } from "./components/android/live-terminal";
import { PaneSnapshot } from "./components/android/pane-snapshot";
import { MovingBar } from "./components/moving-bar";
import { useHeldWhile, useTileDrawn, useZoomTarget, type CardShell } from "./content-slide";
import { BarInset, closePaneAction } from "./frame-model";
import { PANE_NAME_SIDE, PANE_NAME_TYPOGRAPHY, SHELL } from "./pane-name.android";
import type ScreenContract from "./screen";
import type { WorkspaceSession } from "./session";
import { cardZoom, pageCorner, TILE_TEXT } from "./snapshot";
import { usePageCell, useTerminalColors, useTerminalFontSize } from "./terminal";
import { spokenSession, text } from "./text";
import { cardGrow, SHRINK_DIM, TILE_CORNER, ZOOM_SPRING, type GrowShape } from "./zoom-out";

/** The snapshot's corners on a tile, and the shell's around it, which keeps its inset at the corners. */
const SHELL_CORNER = TILE_CORNER;
const CORNER = SHELL_CORNER - SHELL.inset;
/** Close's glyph, in the bar's trailing corner. */
const CLOSE_GLYPH = 18;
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
  const zooming = useZooming(session);
  const { stage, growing, covers, grow, onGrown } = useCardGrowth(session);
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
    <View ref={stage} style={styles.fill} collapsable={false}>
      {/* TalkBack reaches no tile under a card that covers the canvas, as no touch does. */}
      <View style={styles.fill} importantForAccessibility={covers ? "no-hide-descendants" : "auto"}>
        <CanvasView
          key={tab.id}
          tab={tab}
          covered={session.settled}
          onEmpty={() => session.pickSplit(null)}
          onBand={session.bandShown}
          onShown={session.tilesShown}
          renderTile={(props) => (
            <Tile
              {...props}
              session={session}
              zooming={props.tile.pane.id === zooming}
              onGrow={grow}
            />
          )}
        />
      </View>
      {growing !== null && covers && (
        <GrowOverlay key={growing.pane.id} growing={growing} session={session} onGrown={onGrown} />
      )}
    </View>
  );
}

/**
 * A Pane's tile: a shell with the Pane's name and Close in a bar at its top, and its snapshot set
 * in under the bar. A tap grows the card into the Pane's screen; touch and hold for Split right
 * and Split down. While a split waits for its Pane, the half the new Pane takes shows over each
 * tile's snapshot, and a tap splits that Pane.
 */
function Tile({
  tile,
  snapshotHeight,
  nameLineHeight,
  nameHidden,
  session,
  zooming,
  onGrow,
}: TileProps & {
  session: WorkspaceSession;
  /** This tile's Pane screen is on top or zooming in or out. */
  zooming: boolean;
  /** Grows the card to its Pane's screen, which opens as it lands. */
  onGrow: (opening: Opening) => void;
}) {
  const { pane } = tile;
  const { tab, commands, picking } = session;
  const colors = useColors();
  const material = useMaterialColors();
  const terminal = useTerminalColors();
  const fontSize = useTerminalFontSize();
  const well = { width: tile.width - 2 * SHELL.inset, height: snapshotHeight };
  // The bar takes the rest of the space the canvas makes for the name, past the inset under the
  // snapshot, so it grows with the text size.
  const bar = tile.height - snapshotHeight - SHELL.inset;
  // The Pane's text covers the snapshot, as large as it goes: see `cardZoom`. One size from the
  // start of a zoom through its landing, for the tile and the page that meets it. A canvas drawn
  // again under a zoom out measures the page's cell late, so the zoom the card opened at stands
  // until its Pane's screen is back on it.
  const shown = session.screens[pane.id];
  const opened = OPENED_AT.get(pane.id);
  useEffect(() => {
    if (!zooming) OPENED_AT.delete(pane.id);
  }, [zooming, pane.id]);
  const cell = usePageCell(fontSize);
  const zoom = useHeldWhile(
    zooming && opened !== undefined ? opened : cardZoom(well, shown, cell, fontSize),
    zooming,
    shown !== undefined && shown.sourceColumns > 0 && shown.sourceRows > 0,
  );
  const [held, setHeld] = useState(false);
  const closing = commands.closing(pane.id);
  const splits = session.canSplit(pane);
  const half = picking === null || !splits ? null : splitHalf(picking, well.width, well.height);
  // While a split waits for its Pane, the tile has no Close.
  const closable = picking === null;
  // The whole card grows until its text meets the page's text, `zoom` times larger, and the page
  // shrinks back into the whole card, whose shell the stage draws around it as it lands.
  const corner = pageCorner(0, TILE_TEXT, zoom);
  const name = nameHidden ? "" : pane.name;
  const shell: CardShell = {
    bar,
    inset: SHELL.inset,
    color: colors.groupedRow as string,
    name,
    lineHeight: nameLineHeight,
    closable,
    ink: { name: colors.text as string, close: material.onSurfaceVariant },
  };
  const fit = {
    anchor: { x: corner.x - SHELL.inset * zoom, y: corner.y - bar * zoom },
    scale: zoom,
    shell,
  };
  // A Pane screen zooms out into its tile however it came in, and finds the tile by the Pane. It
  // reads `fit` from the tile as it finds it.
  const target = useZoomTarget(pane.id, fit);
  const drawn = useTileDrawn(pane.id);
  const view = useRef<ComponentRef<typeof View>>(null);
  // Registered after every commit, and again as a hidden canvas shows, which detaches refs.
  useLayoutEffect(() => target(view.current) ?? undefined);
  // The canvas stays drawn under a Pane's screen, so the tile shows from when it mounts.
  useLayoutEffect(() => {
    drawn(true);
    return () => drawn(false);
    // Told once, for the tile's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const open = () =>
    onGrow({
      pane,
      card: placeOf(view.current),
      anchor: fit.anchor,
      zoom,
      bar,
      name,
      lineHeight: nameLineHeight,
      closable,
    });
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
    <View ref={view} style={styles.fill} collapsable={false}>
      <ScreenHost>
        <DropdownMenu
          expanded={held}
          onDismissRequest={() => setHeld(false)}
          color={material.surfaceContainerHigh}
          cornerRadius={MENU_CORNER}
          shadowElevation={MENU_ELEVATION}
        >
          <DropdownMenu.Trigger>
            <Column
              modifiers={[
                fillMaxSize(),
                clip(Shapes.RoundedCorner(SHELL_CORNER)),
                background(colors.groupedRow),
                combinedClickable({
                  onClick: picking !== null ? () => session.split(pane, picking) : open,
                  onLongClick: picking === null ? () => setHeld(true) : undefined,
                }),
                // TalkBack names the tile by its Pane, then says what it shows in place of a
                // screen; the snapshot and the name in the bar are hidden from it. Close keeps its
                // own label.
                semantics({
                  contentDescription: [pane.name, spokenSession(session.screens[pane.id])]
                    .filter((part) => part !== undefined)
                    .join(", "),
                }),
              ]}
            >
              {/* Every name is set at the line height that holds the tallest line's fonts, and the
                canvas makes the bar that tall. The name is clipped to the bar, so a glyph drawn
                past its font's own line never reaches the snapshot under it. */}
              <Row
                verticalAlignment="center"
                modifiers={[fillMaxWidth(), height(bar), clip(Shapes.Rectangle)]}
              >
                <Text
                  maxLines={1}
                  overflow="ellipsis"
                  style={{ typography: PANE_NAME_TYPOGRAPHY, lineHeight: nameLineHeight }}
                  modifiers={[
                    weight(1),
                    padding(PANE_NAME_SIDE, 0, closable ? 0 : PANE_NAME_SIDE, 0),
                    alpha(nameHidden ? 0 : 1),
                    hiddenFromAccessibility(),
                  ]}
                >
                  {pane.name}
                </Text>
                {closable && (
                  <IconButton
                    enabled={!closing}
                    onClick={() => tab && commands.closePane(tab, pane)}
                    modifiers={[size(bar, bar)]}
                  >
                    <Icon
                      source={closeIcon}
                      tint={material.onSurfaceVariant}
                      contentDescription={`${text.closePane}, ${pane.name}`}
                      modifiers={[size(CLOSE_GLYPH, CLOSE_GLYPH)]}
                    />
                  </IconButton>
                )}
              </Row>
              {/* No line around the snapshot: the shell's own color sets it apart. */}
              <Box
                modifiers={[
                  padding(SHELL.inset, 0, SHELL.inset, SHELL.inset),
                  fillMaxWidth(),
                  height(well.height),
                  clip(Shapes.RoundedCorner(CORNER)),
                ]}
              >
                <PaneSnapshot
                  screen={session.screens[pane.id]}
                  terminal={terminal}
                  zoom={zoom}
                  hidden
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
              </Box>
            </Column>
          </DropdownMenu.Trigger>
          <DropdownMenu.Items>
            {item(text.splitRight, () => session.split(pane, "right"))}
            {item(text.splitDown, () => session.split(pane, "down"))}
          </DropdownMenu.Items>
        </DropdownMenu>
      </ScreenHost>
    </View>
  );
}

/** How far a growing card is when it counts as there: within two points of the page's edges. */
const ARRIVED = 0.995;
/**
 * How many frames a card waits before it shows and starts to grow: Compose draws the page's
 * snapshot that long after it mounts, and the tile under the card shows until then.
 */
const DRAWS_IN = 3;

/**
 * A card growing from its tile into its Pane's page, over the canvas, by `cardGrow`: its shell
 * grows to the stage's edges, and the page's own snapshot, in the well inside it, grows from the
 * card's text to the page's. Its last frame is the page as its screen draws it, so `onGrown`
 * opens the Pane's screen at once in its place, at rest. Nothing but the card moves meanwhile:
 * a screen that mounted on the way would stop it for as long.
 */
function GrowOverlay({
  growing,
  session,
  onGrown,
}: {
  growing: Growing;
  session: WorkspaceSession;
  onGrown: () => void;
}) {
  const colors = useColors();
  const material = useMaterialColors();
  const terminal = useTerminalColors();
  const { card, page, anchor, zoom, bar, name, lineHeight, closable } = growing;
  const shape: GrowShape = { card, page, anchor, zoom, bar, inset: SHELL.inset };
  // The page's snapshot, drawn wide and tall enough to cover the card's well at the card's text
  // size too: a card wider than the page shows more columns than the page does.
  const drawn = {
    width: Math.max(page.width, (card.width - 2 * SHELL.inset) * zoom),
    height: Math.max(page.height, (card.height - bar - SHELL.inset) * zoom),
  };
  const progress = useSharedValue(0);
  const shown = useSharedValue(0);
  // The growth starts on the UI thread, some of its frames on, whatever JavaScript is doing by
  // then: the header's new name is on its way through it at the same time.
  useLayoutEffect(() => {
    scheduleOnUI(() => {
      "worklet";
      const wait = (frames: number) => {
        if (frames > 0) return requestAnimationFrame(() => wait(frames - 1));
        shown.value = 1;
        progress.value = withSpring(1, ZOOM_SPRING);
      };
      wait(DRAWS_IN);
    });
    // Grows once, as it mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The spring's last hundredth takes as long again as the rest: the card is there, to the eye,
  // well before, and its Pane's screen opens then.
  useAnimatedReaction(
    () => progress.value >= ARRIVED,
    (there, was) => {
      if (!there || was) return;
      progress.value = 1;
      scheduleOnRN(onGrown);
    },
  );
  const shade = useAnimatedStyle(() => ({ opacity: SHRINK_DIM * progress.value * shown.value }));
  const shell = useAnimatedStyle(() => {
    const { frame: to, radius } = cardGrow(shape, progress.value);
    return {
      opacity: shown.value,
      left: to.x,
      top: to.y,
      width: to.width,
      height: to.height,
      borderRadius: radius,
    };
  });
  const title = useAnimatedStyle(() => ({ opacity: cardGrow(shape, progress.value).formed }));
  const wellStyle = useAnimatedStyle(() => {
    const { well: to, wellRadius } = cardGrow(shape, progress.value);
    return { left: to.x, top: to.y, width: to.width, height: to.height, borderRadius: wellRadius };
  });
  const picture = useAnimatedStyle(() => {
    const { picture: to } = cardGrow(shape, progress.value);
    return { transform: [{ translateX: to.x }, { translateY: to.y }, { scale: to.scale }] };
  });
  return (
    // It takes the touches on the canvas under it, whose tiles are not where the card shows.
    <View
      style={StyleSheet.absoluteFill}
      onStartShouldSetResponder={() => true}
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View style={[StyleSheet.absoluteFill, styles.shade, shade]} />
      <Animated.View style={[styles.ground, { backgroundColor: colors.groupedRow }, shell]}>
        {/* The name in the bar, under the well, which covers it as the bar goes. */}
        <Animated.View style={[styles.grow, { width: card.width, height: bar }, title]}>
          <MovingBar
            name={name}
            bar={bar}
            lineHeight={lineHeight}
            closable={closable}
            ink={{ name: colors.text as string, close: material.onSurfaceVariant }}
          />
        </Animated.View>
        <Animated.View style={[styles.ground, { backgroundColor: terminal.background }, wellStyle]}>
          {/* The page as its screen draws it, from its top-left corner: drawn once into a texture,
              which scales, where text drawn again at every size would cost the growth its frames. */}
          <Animated.View style={[styles.grow, drawn, picture]} renderToHardwareTextureAndroid>
            <ScreenHost>
              <Box modifiers={[fillMaxSize()]}>
                <PaneSnapshot screen={session.screens[growing.pane.id]} terminal={terminal} page />
              </Box>
            </ScreenHost>
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/** `color`, `#rrggbb` or `#rrggbbaa`, at `alpha` out of 255. */
function translucent(color: string, alpha: number): string {
  return `${color.slice(0, 7)}${alpha.toString(16).padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { position: "absolute", left: 0, top: 0, transformOrigin: "top left" },
  shade: { backgroundColor: "black" },
  ground: { position: "absolute", overflow: "hidden" },
});

CanvasScreen satisfies typeof ScreenContract;
