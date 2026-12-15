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
  return useSyncExternalStore(subscribe, () => growing);
}

/**
 * The grown card that still covers the canvas, under the Pane's screen it grew into: it stays a
 * few frames after that screen comes in, which draws that much later.
 */
let cover: (() => void) | null = null;

/** Says how to take away the grown card that covers the canvas, or that none does. */
export function setGrownCover(drop: (() => void) | null) {
  cover = drop;
}

/**
 * Takes the grown card off the canvas, which a Pane's screen on its way out is about to show.
 * Says whether one was there: the canvas then draws without it a frame on.
 */
export function dropGrownCover(): boolean {
  if (cover === null) return false;
  cover();
  cover = null;
  return true;
}
