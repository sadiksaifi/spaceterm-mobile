import { useState } from "react";

/**
 * The cards a swipe sent aside, and how many times each came back. A native card stays aside
 * until its count changes.
 */
export type Swipes = {
  aside: readonly string[];
  back: Readonly<Record<string, number>>;
};

export const NO_SWIPES: Swipes = { aside: [], back: {} };

/** `swipes` with the card `key` sent aside. */
export function swipedAside(swipes: Swipes, key: string): Swipes {
  return swipes.aside.includes(key) ? swipes : { ...swipes, aside: [...swipes.aside, key] };
}

/**
 * `swipes` once every card aside whose close no longer waits comes back, and every card no longer
 * listed is forgotten. A close waits while its alert is open, while the Machine has not answered,
 * and after the Machine closed it until the card leaves, so the card never shows again on its way
 * out. A close that asked nothing and sent nothing does not wait, so its card comes back at once.
 * Returns `swipes` itself when nothing changes.
 */
export function settle(
  swipes: Swipes,
  listed: readonly string[],
  waits: (key: string) => boolean,
): Swipes {
  const aside = swipes.aside.filter((key) => listed.includes(key) && waits(key));
  const returning = swipes.aside.filter((key) => listed.includes(key) && !waits(key));
  const forgotten = Object.keys(swipes.back).filter((key) => !listed.includes(key));
  if (aside.length === swipes.aside.length && forgotten.length === 0) return swipes;
  const back: Record<string, number> = {};
  for (const key of listed) {
    const count = (swipes.back[key] ?? 0) + (returning.includes(key) ? 1 : 0);
    if (count > 0) back[key] = count;
  }
  return { aside, back };
}

/**
 * Swipe to close for a grid of cards listed as `keys`. A swipe sends its card aside and runs the
 * card's close, the same as its close button; `resetToken` brings the card back once its close no
 * longer `waits`.
 */
export function useSwipeToClose(keys: readonly string[], waits: (key: string) => boolean) {
  const [swipes, setSwipes] = useState(NO_SWIPES);
  // Settled during render, so a close that waits on nothing brings its card back in the render
  // that follows the swipe.
  const settled = settle(swipes, keys, waits);
  if (settled !== swipes) setSwipes(settled);
  return {
    onSwipe(key: string, close: () => void) {
      setSwipes((current) => swipedAside(current, key));
      close();
    },
    resetToken: (key: string) => settled.back[key] ?? 0,
  };
}
