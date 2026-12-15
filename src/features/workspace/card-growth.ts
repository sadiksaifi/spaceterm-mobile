import { useNavigation, useRouter, type NativeStackNavigationProp } from "expo-router";
import { useEffect, useRef, useState, type ComponentRef, type RefObject } from "react";
import type { View } from "react-native";

import type { Pane } from "@/shared/machines/model";

import {
  clearGrowingPane,
  clearGrownCover,
  grownCoverOpened,
  setGrownCover,
  setGrowingPane,
} from "./growing-pane";
import { paneOpener } from "./open-pane";
import { useReduceMotion } from "./reduce-motion";
import type { WorkspaceSession } from "./session";

/** A card that grows to its Pane's screen: where it is, how the page meets it, and its bar. */
export type Growing = {
  pane: Pane;
  /** The card, in the stage. */
  card: { x: number; y: number; width: number; height: number };
  anchor: { x: number; y: number };
  zoom: number;
  bar: number;
  name: string;
  /** The line height the name is set at, where the platform sets one. */
  lineHeight?: number;
  closable: boolean;
  /** The stage the card grows over, in the window: the page fills it. */
  page: { x: number; y: number; width: number; height: number };
};

/** A card to open: `Growing` with the card in the window, or with none where it has no place. */
export type Opening = Omit<Growing, "page" | "card"> & { card: Growing["card"] | null };

/**
 * Where `view` is in the window, read at once: a tap's card starts to grow in the frame after it,
 * with no trip to the native side and back first.
 */
export function placeOf(view: ComponentRef<typeof View> | null) {
  if (view === null) return null;
  const { x, y, width, height } = view.getBoundingClientRect();
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/**
 * The zoom each Pane's card opened at, until its screen is back on the card or its Pane is gone.
 * Kept apart from the canvas, which may be drawn anew under the Pane's screen meanwhile.
 */
export const OPENED_AT = new Map<string, number>();

/** How long a card that grew stays up with no word of its Pane's screen. */
const GROWS_FOR = 1500;
/** How long it stays under its Pane's screen once that is in, which draws a few frames on. */
const LANDED_FOR = 150;
/** Longer than a zoom out, which reports its end late. */
const ZOOM_OUT = 600;

/** Whether `tab` lists `pane` still. */
function lists(tab: { panes: readonly Pane[] }, pane: Pane): boolean {
  return tab.panes.some((each) => each.id === pane.id);
}

/**
 * The card that grows from its tile into its Pane's screen, over the canvas whose `stage` it
 * fills. `grow` starts one from a tile's tap; the canvas draws `growing` while it `covers`, and
 * calls `onGrown` as the card is there, which opens the Pane's screen under it, once. The card
 * goes a few frames after that screen is in, or as the person moves on meanwhile.
 */
export function useCardGrowth(session: WorkspaceSession): {
  stage: RefObject<ComponentRef<typeof View> | null>;
  growing: Growing | null;
  /** Whether the card is over the canvas, which then takes no touch and is hidden from readers. */
  covers: boolean;
  grow: (opening: Opening) => void;
  onGrown: () => void;
} {
  const { tab, view } = session;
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
    // The card opens no screen from here, though it comes to rest before the canvas draws again.
    const drop = () => {
      if (shown.current === growing) shown.current = null;
      setGrowing((now) => (now === growing ? null : now));
    };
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
    // a card with no place in the window, which a screen reader may open all the same.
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
  const onGrown = () => {
    if (growing === null || shown.current !== growing || pushed.current === growing) return;
    pushed.current = growing;
    // The Pane's screen opens under the card, which is there, and Zoom Out sends it back no more.
    grownCoverOpened();
    router.push(session.paneHref(growing.pane, "none"));
  };
  return { stage, growing, covers, grow, onGrown };
}

/** The Pane whose screen is on top, then, after it zooms out, until the zoom has ended. */
export function useZooming(session: WorkspaceSession): string | null {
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
