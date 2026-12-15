import { useSyncExternalStore } from "react";

import type { Pane } from "@/shared/machines/model";

/**
 * The Pane whose card is growing into its screen, which the header names from the
 * card's first step. Kept out of the Workspace's own state: a change there draws every tile again
 * while the card grows, and the card stands still for as long.
 */
let growing: Pane | null = null;
const listeners = new Set<() => void>();

export function setGrowingPane(pane: Pane) {
  if (growing === pane) return;
  growing = pane;
  listeners.forEach((each) => each());
}

/** `pane`'s card grows no more: it is there, or it gave way. A card that began since stays. */
export function clearGrowingPane(pane: Pane) {
  if (growing !== pane) return;
  growing = null;
  listeners.forEach((each) => each());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useGrowingPane(): Pane | null {
  return useSyncExternalStore(subscribe, growingPaneNow);
}

/** The Pane whose card is growing, as of now. */
export function growingPaneNow(): Pane | null {
  return growing;
}

/**
 * The grown card that still covers the canvas, under the Pane's screen it grew into: it stays a
 * few frames after that screen comes in, which draws that much later.
 */
let cover: (() => void) | null = null;
/** Whether that card has opened its Pane's screen, which is then on its way in under it. */
let opened = false;

/** Says how to take away the card that covers the canvas, growing or grown. */
export function setGrownCover(drop: () => void) {
  cover = drop;
  opened = false;
}

/** The card `drop` takes away covers the canvas no more. A card that came since stays. */
export function clearGrownCover(drop: () => void) {
  if (cover !== drop) return;
  cover = null;
  opened = false;
}

/** The card that covers the canvas has opened its Pane's screen. */
export function grownCoverOpened() {
  opened = true;
}

/**
 * Zoom Out or Back while a card covers the canvas with no Pane's screen on top yet. A card still
 * growing goes back to its tile and opens no screen. One that has opened its screen stays: that
 * screen is on its way in, and the canvas shown for a moment before it would be a flash. Says
 * whether a card was there, which then answers the press.
 */
export function cancelGrowth(): boolean {
  if (cover === null) return false;
  if (!opened) dropGrownCover();
  return true;
}

/**
 * Takes the card off the canvas: one that has grown, which a Pane's screen on its way out is
 * about to show, or one still growing, which then opens no screen. Says whether one was there:
 * the canvas then draws without it a frame on.
 */
export function dropGrownCover(): boolean {
  if (cover === null) return false;
  cover();
  cover = null;
  opened = false;
  return true;
}
