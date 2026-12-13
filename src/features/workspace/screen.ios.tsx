import { Host } from "@expo/ui";
import { Button, Image, Text, ZStack } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  background,
  buttonStyle,
  clipped,
  clipShape,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  glassEffect,
  lineLimit,
  onAppear,
  onDisappear,
  padding,
  shapes,
  strokeBorder,
} from "@expo/ui/swift-ui/modifiers";
import { Link, useNavigation, type NativeStackNavigationProp } from "expo-router";
import { use, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type PressableProps,
} from "react-native";

import { EdgeSwipeTarget } from "@/modules/edge-swipe";
import type { SplitSide } from "@/shared/machines/model";
import { useColors } from "@/shared/theme/colors";

import { CanvasView, splitHalf, type TileProps } from "./components/canvas-view";
import { LiveTerminal } from "./components/ios/live-terminal";
import { PaneSnapshot } from "./components/ios/pane-snapshot";
import { useHeldWhile, useTileDrawn, useZoomTarget } from "./content-slide";
import { BarInset, closePaneAction, HeaderInset } from "./frame-model";
import { PANE_NAME_FONT } from "./pane-name.ios";
import type ScreenContract from "./screen";
import type { WorkspaceSession } from "./session";
import { cardZoom, pageCorner, paneTextScale, TILE_TEXT, type SnapshotText } from "./snapshot";
import { usePageCell, useTerminalColors, useTerminalFontSize } from "./terminal";
import { useSwipeHeld } from "./swipe-held";
import { spokenSession, text } from "./text";
import { TILE_CORNER } from "./zoom-out";

/** The tile's metrics from the mockups. */
const CORNER = TILE_CORNER;
const CLOSE_SIZE = 30;
const CLOSE_INSET = 8;
/** The space between the snapshot and the name under it. */
const NAME_GAP = 4;
/** Longer than the system's zoom out, which reports its end late. */
const ZOOM_OUT = 600;

/**
 * Where a tile of `width` by `height` lands on the Pane screen when the zoom has grown it: at the
 * top-left corner of the Pane screen's snapshot, at `pageCorner` under the `header`, `scale` times
 * larger, its `cardZoom`, so the tile's text meets the Pane screen's from the zoom's start to its
 * end and one screen shows on the way.
 */
function zoomAlignment(width: number, height: number, header: number, scale: number) {
  return {
    ...pageCorner(header, TILE_TEXT, scale),
    width: width * scale,
    height: height * scale,
  };
}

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
  const header = use(HeaderInset);
  const terminal = useTerminalColors();
  const fontSize = useTerminalFontSize();
  const zooming = useZooming(session);
  // A Pane screen has left and shrinks into its tile.
  const landing = zooming !== null && (session.zoomed ?? session.named) == null;
  const swiped = useSwipeHeld(session.swiping);
  if (tab === null) return <View style={styles.fill} />;
  if (only !== null) {
    // As a Pane screen draws it, lined up with the live terminal over it.
    const scale = paneTextScale(fontSize);
    const corner = pageCorner(header, TILE_TEXT, scale);
    // The whole page, in the terminal's background, with the text between the bars.
    return (
      <View
        style={[
          styles.fill,
          {
            paddingTop: corner.y,
            paddingBottom: inset,
            backgroundColor: terminal.background,
          },
        ]}
      >
        {/* VoiceOver reads the live terminal's own lines, not the snapshot under it. */}
        <View style={[styles.fill, { marginLeft: corner.x }]} accessibilityElementsHidden={live}>
          <Snapshot
            session={session}
            paneId={only.id}
            scale={scale}
            text={TILE_TEXT}
            framed={false}
          />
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
      // A swipe may move the Pane screen over a picture of the canvas from before the screen came
      // in. So the canvas does not scroll to the Pane's tile under a swipe: it scrolls once the
      // swipe is let go short, and never under a screen that leaves.
      covered={session.swiping ? null : session.settled}
      // Nor do the tiles move while a Pane screen is on its way back to its tile, by a swipe or by
      // Zoom Out, as when a name's change takes more room for them: it lands where it aimed.
      held={swiped || landing}
      onEmpty={() => session.pickSplit(null)}
      onBand={session.bandShown}
      onShown={session.tilesShown}
      renderTile={(props) => (
        <Tile {...props} session={session} zooming={props.tile.pane.id === zooming} />
      )}
    />
  );
}

/** The Pane whose screen is on top, then, after it zooms out, until the zoom has ended. */
function useZooming(session: WorkspaceSession): string | null {
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>();
  // On its way out the header still names the Pane, until its screen starts back.
  const zoomed = session.zoomed?.id ?? session.named?.id ?? null;
  const [returning, setReturning] = useState<string | null>(null);
  if (zoomed !== null && zoomed !== returning) setReturning(zoomed);
  useEffect(() => {
    if (zoomed !== null || returning === null) return;
    const timer = setTimeout(() => setReturning(null), ZOOM_OUT);
    const stop = navigation.addListener("transitionEnd", (event) => {
      if (!event.data.closing) setReturning(null);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [navigation, zoomed, returning]);
  return returning;
}

/** A Pane's snapshot as large as the view it is in, in a rounded frame unless not `framed`. */
function Snapshot({
  session,
  paneId,
  scale = 1,
  zoom,
  text: type,
  hidden,
  framed = true,
  onDrawn,
}: {
  session: WorkspaceSession;
  paneId: string;
  scale?: number;
  /** A tile's `cardZoom`. */
  zoom?: number;
  text?: SnapshotText;
  /** In a tile, whose Pane name speaks for it. */
  hidden?: boolean;
  framed?: boolean;
  /** The system has put the snapshot on screen, or taken it off. */
  onDrawn?: (shows: boolean) => void;
}) {
  const colors = useColors();
  const terminal = useTerminalColors();
  return (
    // Another Pane's screen in its place comes in a host of its own. SwiftUI keeps the text a
    // view drew, and moves a view taken out of a host it keeps.
    <Host key={paneId} style={styles.fill} ignoreSafeArea="all">
      <ZStack
        modifiers={[
          frame({ maxWidth: FILL, maxHeight: FILL }),
          background(terminal.background),
          ...(onDrawn ? [onAppear(() => onDrawn(true)), onDisappear(() => onDrawn(false))] : []),
          ...(framed
            ? [
                clipShape("roundedRectangle", CORNER),
                strokeBorder({
                  content: colors.separator,
                  style: { lineWidth: 1 },
                  shape: "roundedRectangle",
                  cornerRadius: CORNER,
                }),
              ]
            : []),
        ]}
      >
        <PaneSnapshot
          screen={session.screens[paneId]}
          terminal={terminal}
          scale={scale}
          zoom={zoom}
          text={type}
          hidden={hidden}
        />
      </ZStack>
    </Host>
  );
}

/**
 * A Pane's tile: its snapshot, with Close at the top right and its name under it. A tap zooms
 * into the Pane's screen; touch and hold for Split Right and Split Down. While a split waits for
 * its Pane, the half the new Pane takes shows over each tile, and a tap splits that Pane.
 */
function Tile({
  tile,
  snapshotHeight,
  nameHidden,
  session,
  zooming,
}: TileProps & {
  session: WorkspaceSession;
  /** This tile's Pane screen is on top or zooming in or out. */
  zooming: boolean;
}) {
  const { pane } = tile;
  const { tab, commands, picking } = session;
  const header = use(HeaderInset);
  const fontSize = useTerminalFontSize();
  const closing = commands.closing(pane.id);
  const splits = session.canSplit(pane);
  const [touch, setTouch] = useState<"none" | "down" | "up">("none");
  const link = useRef<LinkPress>(null);
  // A tap zooms after the touch ends, and the Pane screen counts as on top a little later.
  useEffect(() => {
    if (touch !== "up") return;
    const timer = setTimeout(() => setTouch("none"), ZOOM_OUT);
    return () => clearTimeout(timer);
  }, [touch]);
  const size = { width: tile.width, height: snapshotHeight };
  // The Pane's text covers the tile, as large as it goes: see `cardZoom`. One size from the start
  // of a zoom or swipe through its landing, for the tile and the page that meets it.
  const shown = session.screens[pane.id];
  // VoiceOver skips the snapshot, so the tile says what it shows in place of a screen.
  const state = spokenSession(shown);
  const spoken = state === undefined ? undefined : { text: state };
  const zoom = useHeldWhile(
    cardZoom(size, shown, usePageCell(fontSize), fontSize),
    zooming || session.swiping,
    shown !== undefined && shown.sourceColumns > 0 && shown.sourceRows > 0,
  );
  // The page meets the tile at the tile's text: its corner under the header, `zoom` times larger.
  const fit = { anchor: pageCorner(header, TILE_TEXT, zoom), scale: zoom };
  // A Pane screen that came in another way than from this tile zooms out into it all the same,
  // and so does one a swipe takes away, which finds the tile by the Pane. Each reads `fit` from
  // the tile as it finds it.
  const target = useZoomTarget(pane.id, fit);
  const drawn = useTileDrawn(pane.id);
  const snapshot = (
    <View ref={target} style={size}>
      <EdgeSwipeTarget name={pane.id} anchor={fit.anchor} scale={fit.scale} style={styles.fill}>
        <Snapshot
          session={session}
          paneId={pane.id}
          zoom={zoom}
          text={TILE_TEXT}
          hidden
          onDrawn={drawn}
        />
      </EdgeSwipeTarget>
    </View>
  );
  // The system hides the zoom's source while it zooms, so a copy under it keeps the tile in place:
  // the Pane screen grows out of the tile and shrinks back into it. It comes with the touch, which
  // gives its view time to draw before the zoom starts.
  const copy = (touch !== "none" || zooming) && picking === null && (
    <View style={[styles.copy, size]} pointerEvents="none" accessibilityElementsHidden>
      <Snapshot session={session} paneId={pane.id} zoom={zoom} text={TILE_TEXT} hidden />
    </View>
  );
  const body =
    picking !== null ? (
      <Pressable accessible={false} disabled={!splits} onPress={() => session.split(pane, picking)}>
        {snapshot}
        {splits && <SplitOverlay side={picking} width={tile.width} height={snapshotHeight} />}
      </Pressable>
    ) : (
      <Link href={session.paneHref(pane)} asChild>
        <Link.Trigger>
          <Link.AppleZoom alignmentRect={zoomAlignment(tile.width, snapshotHeight, header, zoom)}>
            <LinkPressable
              ref={link}
              accessible={false}
              style={styles.source}
              onPressIn={() => setTouch("down")}
              onPressOut={() => setTouch("up")}
            >
              {snapshot}
            </LinkPressable>
          </Link.AppleZoom>
        </Link.Trigger>
        <Link.Menu>
          <Link.MenuAction
            icon="rectangle.split.2x1"
            disabled={!splits}
            onPress={() => session.split(pane, "right")}
          >
            {text.splitRight}
          </Link.MenuAction>
          <Link.MenuAction
            icon="rectangle.split.1x2"
            disabled={!splits}
            onPress={() => session.split(pane, "down")}
          >
            {text.splitDown}
          </Link.MenuAction>
        </Link.Menu>
      </Link>
    );

  // VoiceOver's double tap does what a tap does, wherever the tile's middle is: under the bars
  // or off screen, where a tap VoiceOver made there would land on something else.
  const activate = () => {
    if (picking !== null) {
      if (splits) session.split(pane, picking);
      return;
    }
    // The copy under the zoom comes with the touch, and draws before the zoom starts.
    setTouch("up");
    requestAnimationFrame(() => link.current?.press());
  };

  return (
    <View style={styles.fill}>
      {copy}
      {/* VoiceOver finds no view inside the link's native views, which take no room, so the tile
          speaks from a view of its size. */}
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={pane.name}
        accessibilityValue={spoken}
        accessibilityState={{ disabled: picking !== null && !splits }}
        onAccessibilityTap={activate}
        style={size}
      >
        {body}
      </View>
      {picking === null && (
        <Host style={styles.close} ignoreSafeArea="all">
          <Button
            onPress={() => tab && commands.closePane(tab, pane)}
            modifiers={[
              buttonStyle("plain"),
              disabled(closing),
              accessibilityLabel(`${text.closePane}, ${pane.name}`),
            ]}
          >
            <Image
              systemName="xmark"
              modifiers={[
                font({ size: 12, weight: "bold" }),
                frame({ width: CLOSE_SIZE, height: CLOSE_SIZE }),
                glassEffect({ glass: { variant: "regular", interactive: true }, shape: "circle" }),
                contentShape(shapes.circle()),
              ]}
            />
          </Button>
        </Host>
      )}
      {/* The tile already says the name to VoiceOver. */}
      <Host
        style={[styles.name, { top: snapshotHeight + NAME_GAP }, nameHidden && styles.hidden]}
        ignoreSafeArea="all"
        pointerEvents="none"
        accessibilityElementsHidden
      >
        <Text
          modifiers={[
            font(PANE_NAME_FONT),
            lineLimit(1),
            frame({ maxWidth: FILL, maxHeight: FILL, alignment: "topLeading" }),
            padding({ horizontal: 4 }),
            // The canvas makes room for the tallest line, so this only guards the card below
            // from a glyph drawn past its font's line.
            clipped(),
          ]}
        >
          {pane.name}
        </Text>
      </Host>
    </View>
  );
}

/** Presses the link from outside it, as a tap on its tile does: with its zoom. */
type LinkPress = { press: () => void };

/**
 * A `Pressable` in a link, which takes the press the link hands it. `ref` presses the link as a
 * tap does, zoom and all, which a press of its own `href` would not: the link adds the zoom's
 * source to the press it hands its child.
 */
function LinkPressable({
  ref,
  onPress,
  ...props
}: Omit<PressableProps, "onPress"> & {
  ref: Ref<LinkPress>;
  /** The link's press, which needs no touch. */
  onPress?: (event?: GestureResponderEvent) => void;
}) {
  useImperativeHandle(ref, () => ({ press: () => onPress?.() }), [onPress]);
  return <Pressable {...props} onPress={onPress} />;
}

/** The half of a tile that Split Right or Split Down gives the new Pane, with a plus in it. */
function SplitOverlay({ side, width, height }: { side: SplitSide; width: number; height: number }) {
  const colors = useColors();
  const half = splitHalf(side, width, height);
  const box = { left: half.x, top: half.y, width: half.width, height: half.height };
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.half, box, { backgroundColor: colors.tint }]} />
      <View style={[styles.halfEdge, box, { borderColor: colors.tint }]} />
      <Host style={[styles.plus, box]} ignoreSafeArea="all">
        <Image
          systemName="plus"
          modifiers={[
            font({ size: 24, weight: "semibold" }),
            foregroundStyle({ type: "color", color: colors.tint }),
            // Fills the half, which centers the plus in it.
            frame({ maxWidth: FILL, maxHeight: FILL }),
          ]}
        />
      </Host>
    </View>
  );
}

const FILL = Number.POSITIVE_INFINITY;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  close: {
    position: "absolute",
    top: CLOSE_INSET,
    right: CLOSE_INSET,
    width: CLOSE_SIZE,
    height: CLOSE_SIZE,
  },
  // The rest of the tile under the snapshot, which the canvas makes room for at every text size.
  name: { position: "absolute", left: 0, right: 0, bottom: 0 },
  hidden: { opacity: 0 },
  copy: { position: "absolute", top: 0, left: 0 },
  // The zoom's mask starts and ends with the tile's corners.
  source: { borderRadius: CORNER, overflow: "hidden" },
  plus: { position: "absolute" },
  half: { position: "absolute", borderRadius: CORNER, opacity: 0.22 },
  halfEdge: { position: "absolute", borderRadius: CORNER, borderWidth: 2 },
});

CanvasScreen satisfies typeof ScreenContract;
