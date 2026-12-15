import { Host } from "@expo/ui";
import { Button, HStack, Image, Text, VStack, ZStack } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  background,
  buttonStyle,
  clipShape,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  onAppear,
  onDisappear,
  opacity,
  padding,
  shapes,
  strokeBorder,
} from "@expo/ui/swift-ui/modifiers";
import { Link, useNavigation, useRouter, type NativeStackNavigationProp } from "expo-router";
import {
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type PressableProps,
} from "react-native";

import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";

import { EdgeSwipeTarget } from "@/modules/edge-swipe";
import type { Pane, SplitSide } from "@/shared/machines/model";
import { useColors } from "@/shared/theme/colors";

import { CanvasView, splitHalf, type TileProps } from "./components/canvas-view";
import { LiveTerminal } from "./components/ios/live-terminal";
import { PaneSnapshot } from "./components/ios/pane-snapshot";
import { useHeldWhile, useTileDrawn, useZoomTarget } from "./content-slide";
import { BarInset, closePaneAction, HeaderInset } from "./frame-model";
import { clearGrowingPane, clearGrownCover, setGrownCover, setGrowingPane } from "./growing-pane";
import { paneOpener } from "./open-pane";
import { PANE_NAME_FONT, SHELL } from "./pane-name.ios";
import { useReduceMotion } from "./reduce-motion";
import type ScreenContract from "./screen";
import type { WorkspaceSession } from "./session";
import { cardZoom, pageCorner, paneTextScale, TILE_TEXT, type SnapshotText } from "./snapshot";
import { usePageCell, useTerminalColors, useTerminalFontSize } from "./terminal";
import { spokenSession, text } from "./text";
import { cardGrow, SHRINK_DIM, TILE_CORNER, ZOOM_SPRING, type GrowShape } from "./zoom-out";

/** The snapshot's corners on a tile, and the shell's around it, which keeps its inset at the corners. */
const SHELL_CORNER = TILE_CORNER;
const CORNER = SHELL_CORNER - SHELL.inset;
/** The space between the shell's leading edge and the name. */
const NAME_SIDE = 12;
/** Longer than the system's zoom out, which reports its end late. */
const ZOOM_OUT = 600;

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
  const colors = useColors();
  const terminal = useTerminalColors();
  const fontSize = useTerminalFontSize();
  const zooming = useZooming(session);
  const router = useRouter();
  const stage = useRef<ComponentRef<typeof View>>(null);
  const [growing, setGrowing] = useState<Growing | null>(null);
  // The card on the canvas now, and the one whose Pane's screen has opened: a card opens its
  // screen once, and not at all once it has given way.
  const shown = useRef<Growing | null>(null);
  const pushed = useRef<Growing | null>(null);
  // The card that grew goes a few frames after its Pane's screen is in, which has drawn by then:
  // one that is only on top has not, the first after a launch least of all. Nothing that happens
  // meanwhile puts that off: a Zoom Out or a swipe within those frames takes the card away at
  // once, as the canvas is about to show under the screen.
  const there = growing !== null && session.onTop === growing.pane.id;
  const drawn = growing !== null && session.settled === growing.pane.id;
  useEffect(() => {
    if (growing === null) return;
    const drop = () => setGrowing((now) => (now === growing ? null : now));
    shown.current = growing;
    // The header names the Pane as its card starts to grow.
    setGrowingPane(growing.pane);
    setGrownCover(drop);
    const timer = setTimeout(drop, GROWS_FOR);
    // The card goes with the canvas too, and the header names its Pane no more.
    return () => {
      clearTimeout(timer);
      shown.current = null;
      clearGrownCover(drop);
      clearGrowingPane(growing.pane);
    };
  }, [growing]);
  useEffect(() => {
    if (growing === null || !drawn) return;
    // Not cleared: the card goes whatever the screen does next.
    setTimeout(() => setGrowing((now) => (now === growing ? null : now)), LANDED_FOR);
  }, [growing, drawn]);
  // The Workspace names the Pane itself once its screen is on top.
  const named = growing !== null && session.named?.id === growing.pane.id;
  useEffect(() => {
    if (named && growing !== null) clearGrowingPane(growing.pane);
  }, [named, growing]);
  // A card gives way as the person moves on. Before its screen is on top: its Pane closes,
  // another Tab is picked, or the Machine is no longer connected. Under its screen: a swipe takes
  // that screen away.
  const { view } = session;
  const stays =
    growing !== null && tab !== null && lists(tab, growing.pane) && view.kind === "tabs";
  const gone = growing !== null && (there ? session.swiping : !stays);
  if (gone) setGrowing(null);
  const covers = growing !== null && !gone;
  const reduced = useReduceMotion();
  const navigation = useNavigation();
  // One Pane screen above the canvas, whatever taps come before it is up: see `paneOpener`.
  const [opens] = useState(paneOpener);
  const grow = ({ card, ...next }: Opening) => {
    if (growing !== null) return;
    const page = placeOf(stage.current);
    // With Reduce Motion the Pane's screen fades in over the canvas, and nothing grows. Nor does
    // a card with no place in the window, which VoiceOver may open all the same.
    if (reduced || card === null || page === null) {
      if (!opens(navigation.isFocused(), navigation.getState())) return;
      OPENED_AT.set(next.pane.id, next.zoom);
      return router.push(session.paneHref(next.pane, "fade"));
    }
    OPENED_AT.set(next.pane.id, next.zoom);
    // The header names the Pane as the card is on the canvas, and until it is gone: see the
    // effect above, which runs as this tap's render commits.
    setGrowing({ ...next, card: { ...card, x: card.x - page.x, y: card.y - page.y }, page });
  };
  // The zoom a card opened at stands while its Pane is listed, and no longer.
  useEffect(() => {
    if (view.kind !== "tabs") return;
    for (const id of OPENED_AT.keys()) {
      if (!view.workspace.tabs.some((each) => each.panes.some((pane) => pane.id === id))) {
        OPENED_AT.delete(id);
      }
    }
  }, [view]);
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
  // The canvas and its tiles in the colors of a grouped list, as Home lists the Workspaces.
  return (
    <View ref={stage} style={[styles.fill, { backgroundColor: colors.groupedBackground }]}>
      {/* VoiceOver reaches no tile under a card that covers the canvas, as no touch does. */}
      <View style={styles.fill} accessibilityElementsHidden={covers}>
        <CanvasView
          key={tab.id}
          tab={tab}
          // A swipe may move the Pane screen over a picture of the canvas from before the screen came
          // in. So the canvas does not scroll to the Pane's tile under a swipe: it scrolls once the
          // swipe is let go short, and never under a screen that leaves.
          covered={session.swiping ? null : session.settled}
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
        <GrowOverlay
          key={growing.pane.id}
          growing={growing}
          session={session}
          onGrown={() => {
            if (shown.current !== growing || pushed.current === growing) return;
            pushed.current = growing;
            // The Pane's screen opens under the card, which is there.
            router.push(session.paneHref(growing.pane, "none"));
          }}
        />
      )}
    </View>
  );
}

/** Whether `tab` lists `pane` still. */
function lists(tab: { panes: readonly Pane[] }, pane: Pane): boolean {
  return tab.panes.some((each) => each.id === pane.id);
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
          // The ring keeps the snapshot apart from its shell where the Terminal Theme's background
          // is the shell's color.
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
 * A Pane's tile: a shell with the Pane's name and Close in a bar at its top, and its
 * snapshot set in under the bar. A tap on the snapshot or the name zooms into the Pane's screen;
 * touch and hold the snapshot for Split Right and Split Down. While a split waits for its Pane,
 * the half the new Pane takes shows over each tile, and a tap splits that Pane.
 */
function Tile({
  tile,
  snapshotHeight,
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
  const header = use(HeaderInset);
  const colors = useColors();
  const fontSize = useTerminalFontSize();
  const closing = commands.closing(pane.id);
  const splits = session.canSplit(pane);
  const size = { width: tile.width - 2 * SHELL.inset, height: snapshotHeight };
  // The bar takes the rest of the space the canvas makes for the name, past the inset under the
  // snapshot, so it grows with the text size.
  const bar = tile.height - snapshotHeight - SHELL.inset;
  // The Pane's text covers the tile, as large as it goes: see `cardZoom`. One size from the start
  // of a zoom or swipe through its landing, for the tile and the page that meets it.
  const shown = session.screens[pane.id];
  // VoiceOver skips the snapshot, so the tile says what it shows in place of a screen.
  const state = spokenSession(shown);
  const spoken = state === undefined ? undefined : { text: state };
  // A canvas drawn again under a zoom out measures the page's cell late, so the zoom the card
  // opened at stands until its Pane's screen is back on it.
  const opened = OPENED_AT.get(pane.id);
  useEffect(() => {
    if (!zooming) OPENED_AT.delete(pane.id);
  }, [zooming, pane.id]);
  const cell = usePageCell(fontSize);
  const zoom = useHeldWhile(
    zooming && opened !== undefined ? opened : cardZoom(size, shown, cell, fontSize),
    zooming || session.swiping,
    shown !== undefined && shown.sourceColumns > 0 && shown.sourceRows > 0,
  );
  // The whole card grows until its text meets the page's text, under the header and `zoom` times
  // larger, as a browser's tab grows to its page; the page shrinks back into the whole card.
  const corner = pageCorner(header, TILE_TEXT, zoom);
  const face = { name: pane.name, bar, size, closable: picking === null, nameHidden };
  const fit = {
    anchor: { x: corner.x - SHELL.inset * zoom, y: corner.y - bar * zoom },
    scale: zoom,
  };
  const card = { width: tile.width, height: tile.height };
  // A Pane screen that came in another way than from this tile zooms out into it all the same,
  // and so does one a swipe takes away, which finds the tile by the Pane. Each reads `fit` from
  // the tile as it finds it.
  const target = useZoomTarget(pane.id, fit);
  const drawn = useTileDrawn(pane.id);
  const view = useRef<ComponentRef<typeof View>>(null);
  const whole = (
    <View ref={view} style={card}>
      <EdgeSwipeTarget
        name={pane.id}
        anchor={fit.anchor}
        scale={fit.scale}
        bar={bar}
        shellInset={SHELL.inset}
        corner={SHELL_CORNER}
        shell={colors.groupedRow}
        title={nameHidden ? "" : pane.name}
        ring={colors.separator}
        close={picking === null}
        style={styles.fill}
      >
        <CardFace {...face}>
          <Snapshot
            session={session}
            paneId={pane.id}
            zoom={zoom}
            text={TILE_TEXT}
            hidden
            onDrawn={drawn}
          />
        </CardFace>
      </EdgeSwipeTarget>
    </View>
  );
  // Registered after every commit, and again as a hidden canvas shows, which detaches refs.
  useLayoutEffect(() => target(view.current) ?? undefined);
  const open = () => {
    onGrow({
      pane,
      card: placeOf(view.current),
      anchor: fit.anchor,
      zoom,
      bar,
      name: nameHidden ? "" : pane.name,
      closable: picking === null,
    });
  };
  const body =
    picking !== null ? (
      <Pressable accessible={false} disabled={!splits} onPress={() => session.split(pane, picking)}>
        {whole}
        {splits && (
          <View style={[styles.well, size, { top: bar }]} pointerEvents="none">
            <SplitOverlay side={picking} width={size.width} height={snapshotHeight} />
          </View>
        )}
      </Pressable>
    ) : (
      <Link href={session.paneHref(pane)} asChild>
        <Link.Trigger>
          <LinkPressable accessible={false} style={styles.source} onOpen={open}>
            {whole}
          </LinkPressable>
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
    open();
  };

  const out = zooming && session.swiping;
  return (
    <View style={styles.fill}>
      {/* VoiceOver finds no view inside the link's native views, which take no room, so the tile
          speaks from a view of its size. */}
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={pane.name}
        accessibilityValue={spoken}
        accessibilityState={{ disabled: picking !== null && !splits }}
        onAccessibilityTap={activate}
        style={card}
      >
        {body}
      </View>
      {/* Close, in the bar's trailing corner. The tile already says the name to VoiceOver; Close
          keeps its own label. */}
      {picking === null && (
        <Animated.View
          // A swipe holds the card out of its place, its own Close with it, and this one goes at
          // once. It comes back as the card has landed over it, a moment after the swipe ends.
          style={[
            styles.close,
            { width: bar, height: bar, opacity: out ? 0 : 1 },
            out ? styles.closeOut : styles.closeBack,
          ]}
        >
          <Host style={styles.fill} ignoreSafeArea="all">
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
                  font({ size: 13, weight: "semibold" }),
                  foregroundStyle({ type: "hierarchical", style: "secondary" }),
                  frame({ width: bar, height: bar }),
                  contentShape(shapes.rectangle()),
                ]}
              />
            </Button>
          </Host>
        </Animated.View>
      )}
    </View>
  );
}

/**
 * A `Pressable` in a link, which the link gives its press and its touch and hold menu. A tap
 * calls `onOpen` in place of the link's press, so the card grows before its Pane opens.
 */
function LinkPressable({
  onOpen,
  onPress: _linkPress,
  ...props
}: Omit<PressableProps, "onPress"> & {
  onOpen: () => void;
  /** The link's press, which a tap leaves to `onOpen`. */
  onPress?: (event?: GestureResponderEvent) => void;
}) {
  return <Pressable {...props} onPress={onOpen} />;
}

/** A card that grows to its Pane's screen: where it is, how the page meets it, and its bar. */
type Growing = {
  pane: Pane;
  /** The card, in the stage. */
  card: { x: number; y: number; width: number; height: number };
  anchor: { x: number; y: number };
  zoom: number;
  bar: number;
  name: string;
  closable: boolean;
  /** The stage the card grows over, in the window: the page fills it. */
  page: { x: number; y: number; width: number; height: number };
};

/** A card to open: `Growing` with the card in the window, or with none where it has no place. */
type Opening = Omit<Growing, "page" | "card"> & { card: Growing["card"] | null };

/**
 * Where `view` is in the window, read at once: a tap's card starts to grow in the frame after it,
 * with no trip to the native side and back first.
 */
function placeOf(view: ComponentRef<typeof View> | null) {
  if (view === null) return null;
  const { x, y, width, height } = view.getBoundingClientRect();
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/**
 * The zoom each Pane's card opened at, until its screen is back on the card or its Pane is gone.
 * Kept apart from the canvas, which may be drawn anew under the Pane's screen meanwhile.
 */
const OPENED_AT = new Map<string, number>();

/** How long a card that grew stays up with no word of its Pane's screen. */
const GROWS_FOR = 1500;
/** How far a growing card is when it counts as there: within two points of the screen's edges. */
const ARRIVED = 0.995;
/** How long it stays under its Pane's screen once that is in, which draws a few frames on. */
const LANDED_FOR = 150;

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
  const terminal = useTerminalColors();
  const header = use(HeaderInset);
  const fontSize = useTerminalFontSize();
  const { card, page, anchor, zoom, bar, name, closable } = growing;
  const shape: GrowShape = { card, page, anchor, zoom, bar, inset: SHELL.inset };
  // The page's snapshot, drawn wide and tall enough to cover the card's well at the card's text
  // size too: a card wider than the page shows more columns than the page does.
  const drawn = {
    width: Math.max(page.width, (card.width - 2 * SHELL.inset) * zoom),
    height: Math.max(page.height, (card.height - bar - SHELL.inset) * zoom),
  };
  const progress = useSharedValue(0);
  const shown = useSharedValue(0);
  // The page's snapshot draws a frame or two after it mounts, the tile under it showing until
  // then. The growth starts on the UI thread, two of its frames on, whatever JavaScript is
  // doing by then: the header's new name is on its way through it at the same time.
  useLayoutEffect(() => {
    scheduleOnUI(() => {
      "worklet";
      const go = () => {
        shown.value = 1;
        progress.value = withSpring(1, ZOOM_SPRING);
      };
      requestAnimationFrame(() => requestAnimationFrame(go));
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
  const well = useAnimatedStyle(() => {
    const { well: to, wellRadius } = cardGrow(shape, progress.value);
    return { left: to.x, top: to.y, width: to.width, height: to.height, borderRadius: wellRadius };
  });
  // The line the card draws around its snapshot, which goes with the shell.
  const ring = useAnimatedStyle(() => {
    const { wellRadius, formed } = cardGrow(shape, progress.value);
    return { borderRadius: wellRadius, opacity: formed };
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
      accessibilityElementsHidden
    >
      <Animated.View style={[StyleSheet.absoluteFill, styles.shade, shade]} />
      <Animated.View style={[styles.ground, { backgroundColor: colors.groupedRow }, shell]}>
        {/* The name in the bar, under the well, which covers it as the bar goes. */}
        <Animated.View style={[styles.grow, { width: card.width, height: bar }, title]}>
          <BarName name={name} bar={bar} closable={closable} />
        </Animated.View>
        <Animated.View style={[styles.ground, { backgroundColor: terminal.background }, well]}>
          <Animated.View style={[styles.grow, drawn, picture]}>
            <PageCopy
              session={session}
              paneId={growing.pane.id}
              corner={pageCorner(header, TILE_TEXT, paneTextScale(fontSize))}
              origin={page}
            />
          </Animated.View>
          <Animated.View
            style={[StyleSheet.absoluteFill, styles.ring, { borderColor: colors.separator }, ring]}
          />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/** A Pane's page as its screen draws it under the header, drawn from its snapshot. */
function PageCopy({
  session,
  paneId,
  corner,
  origin,
}: {
  session: WorkspaceSession;
  paneId: string;
  corner: { x: number; y: number };
  origin: { x: number; y: number };
}) {
  const fontSize = useTerminalFontSize();
  return (
    <View style={[styles.fill, { paddingTop: corner.y - origin.y }]}>
      <View style={[styles.fill, { marginLeft: corner.x - origin.x }]}>
        <Snapshot
          session={session}
          paneId={paneId}
          scale={paneTextScale(fontSize)}
          text={TILE_TEXT}
          hidden
          framed={false}
        />
      </View>
    </View>
  );
}

/**
 * A card's name and Close's glyph in its bar, as its tile draws them, which take no touch: one
 * host for both, as each host takes time to come up that the card's first step waits for.
 */
function BarName({ name, bar, closable }: { name: string; bar: number; closable: boolean }) {
  return (
    <Host style={styles.fill} ignoreSafeArea="all">
      <HStack
        spacing={0}
        modifiers={[frame({ maxWidth: FILL, maxHeight: FILL, alignment: "top" })]}
      >
        <Text
          modifiers={[
            font(PANE_NAME_FONT),
            lineLimit(1),
            frame({ maxWidth: FILL, minHeight: bar, maxHeight: bar, alignment: "leading" }),
            padding({ leading: NAME_SIDE, trailing: closable ? 0 : NAME_SIDE }),
            accessibilityHidden(true),
          ]}
        >
          {name}
        </Text>
        {closable && (
          <Image
            systemName="xmark"
            modifiers={[
              font({ size: 13, weight: "semibold" }),
              foregroundStyle({ type: "hierarchical", style: "secondary" }),
              frame({ width: bar, height: bar }),
            ]}
          />
        )}
      </HStack>
    </Host>
  );
}

type CardFaceProps = {
  name: string;
  bar: number;
  size: { width: number; height: number };
  /** Leaves room at the bar's end for Close, which sits over the card on its own. */
  closable: boolean;
  nameHidden: boolean;
  children: ReactNode;
};

/** A card's face: its shell with the name in the bar, and the snapshot set in under the bar. */
function CardFace({ name, bar, size, closable, nameHidden, children }: CardFaceProps) {
  const colors = useColors();
  return (
    <View style={styles.fill}>
      <Host style={StyleSheet.absoluteFill} ignoreSafeArea="all">
        <VStack
          spacing={0}
          modifiers={[
            frame({ maxWidth: FILL, maxHeight: FILL, alignment: "top" }),
            background(colors.groupedRow, shapes.roundedRectangle({ cornerRadius: SHELL_CORNER })),
          ]}
        >
          <Text
            modifiers={[
              font(PANE_NAME_FONT),
              lineLimit(1),
              frame({ maxWidth: FILL, minHeight: bar, maxHeight: bar, alignment: "leading" }),
              padding({ leading: NAME_SIDE, trailing: closable ? bar : NAME_SIDE }),
              opacity(nameHidden ? 0 : 1),
              accessibilityHidden(true),
            ]}
          >
            {name}
          </Text>
        </VStack>
      </Host>
      <View style={[styles.well, size, { top: bar }]}>{children}</View>
    </View>
  );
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
  close: { position: "absolute", top: 0, right: 0 },
  closeOut: { transitionProperty: "opacity", transitionDuration: "1ms" },
  closeBack: {
    transitionProperty: "opacity",
    transitionDuration: "80ms",
    transitionDelay: "320ms",
  },
  well: { position: "absolute", left: SHELL.inset },
  grow: { position: "absolute", left: 0, top: 0, transformOrigin: "top left" },
  shade: { backgroundColor: "black" },
  ring: { borderWidth: 1 },
  ground: { position: "absolute", overflow: "hidden" },
  // The zoom's mask starts and ends with the tile's corners.
  source: { borderRadius: SHELL_CORNER, overflow: "hidden" },
  plus: { position: "absolute" },
  half: { position: "absolute", borderRadius: CORNER, opacity: 0.22 },
  halfEdge: { position: "absolute", borderRadius: CORNER, borderWidth: 2 },
});

CanvasScreen satisfies typeof ScreenContract;
