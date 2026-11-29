import { useState } from "react";

/**
 * The cards a swipe sent aside, and how many times each came back. A native card stays aside
 * until its count changes. `kept`: the cards aside whose close asked first, which keep their
 * places until they come back or leave the list, though the close stops asking meanwhile.
 * `sliding`: the cards a swipe sent aside that have not reported leaving the screen yet.
 */
export type Swipes = {
  aside: readonly string[];
  kept: readonly string[];
  sliding: readonly string[];
  back: Readonly<Record<string, number>>;
};

export const NO_SWIPES: Swipes = { aside: [], kept: [], sliding: [], back: {} };

/** `swipes` with the card `key` sent aside, keeping its place if its close `asks`. */
export function swipedAside(swipes: Swipes, key: string, asks = false): Swipes {
  const kept = asks && !swipes.kept.includes(key) ? [...swipes.kept, key] : swipes.kept;
  const aside = swipes.aside.includes(key) ? swipes.aside : [...swipes.aside, key];
  const sliding = swipes.sliding.includes(key) ? swipes.sliding : [...swipes.sliding, key];
  return aside === swipes.aside && kept === swipes.kept && sliding === swipes.sliding
    ? swipes
    : { ...swipes, aside, kept, sliding };
}

/** `swipes` once the card `key` has left the screen. */
export function slidOff(swipes: Swipes, key: string): Swipes {
  return swipes.sliding.includes(key)
    ? { ...swipes, sliding: swipes.sliding.filter((each) => each !== key) }
    : swipes;
}

/**
 * `swipes` once every card aside whose close no longer waits comes back, and every card no longer
 * listed is forgotten. A close waits while its alert is open, while the Machine has not answered,
 * and after the Machine closed it until the card leaves, so the card never shows again on its way
 * out. A close that asked nothing and sent nothing does not wait, so its card comes back at once.
 * A card that leaves the list while it slides is remembered until it is off the screen. Returns
 * `swipes` itself when nothing changes.
 */
export function settle(
  swipes: Swipes,
  listed: readonly string[],
  waits: (key: string) => boolean,
): Swipes {
  const aside = swipes.aside.filter((key) => listed.includes(key) && waits(key));
  const sliding = swipes.sliding.filter((key) => aside.includes(key) || !listed.includes(key));
  const returning = swipes.aside.filter((key) => listed.includes(key) && !waits(key));
  const kept = (key: string) => listed.includes(key) || sliding.includes(key);
  const forgotten = Object.keys(swipes.back).filter((key) => !kept(key));
  if (
    aside.length === swipes.aside.length &&
    sliding.length === swipes.sliding.length &&
    forgotten.length === 0
  ) {
    return swipes;
  }
  const back: Record<string, number> = {};
  for (const key of new Set([...Object.keys(swipes.back), ...returning])) {
    const count = (swipes.back[key] ?? 0) + (returning.includes(key) ? 1 : 0);
    if (count > 0 && kept(key)) back[key] = count;
  }
  return { aside, kept: swipes.kept.filter((key) => aside.includes(key)), sliding, back };
}

/** A card as `useSwipeToClose` needs it. */
export type SwipeCard = { key: string; onClose: () => void; asks: boolean };

/**
 * `cards` with each of `leaving` back at the place it had when it was swiped, so its slide off
 * finishes before the others close up.
 */
export function withLeaving<T>(
  cards: readonly T[],
  leaving: readonly { card: T; index: number }[],
): readonly T[] {
  if (leaving.length === 0) return cards;
  const shown = [...cards];
  for (const each of [...leaving].sort((a, b) => a.index - b.index)) {
    shown.splice(Math.min(each.index, shown.length), 0, each.card);
  }
  return shown;
}

/**
 * Swipe to close for a grid of `cards`. A swipe sends its card aside and runs the card's close,
 * the same as its close button; `resetToken` brings the card back once its close no longer
 * `waits`. `keepsPlace` says whether the card keeps its place while it is aside. A card whose Tab
 * or Pane leaves before the card is off the screen stays in `shown` until `onOff`.
 */
export function useSwipeToClose<T extends SwipeCard>(
  cards: readonly T[],
  waits: (key: string) => boolean,
) {
  const [swipes, setSwipes] = useState(NO_SWIPES);
  // The cards as they were swiped, and where, for one that leaves the list while it slides.
  const [swiped, setSwiped] = useState<Readonly<Record<string, { card: T; index: number }>>>({});
  const keys = cards.map((card) => card.key);
  // Settled during render, so a close that waits on nothing brings its card back in the render
  // that follows the swipe.
  const settled = settle(swipes, keys, waits);
  if (settled !== swipes) setSwipes(settled);
  const leaving = settled.sliding.flatMap((key) =>
    !keys.includes(key) && swiped[key] ? [swiped[key]] : [],
  );
  return {
    shown: withLeaving(cards, leaving),
    /** As the card at `index` is let go past the threshold; its close goes out at once. */
    onSwipe(card: T, index: number) {
      setSwiped((all) => ({ ...all, [card.key]: { card, index } }));
      setSwipes((current) => swipedAside(current, card.key, card.asks));
      card.onClose();
    },
    /** Once the card is off the screen, or faded out. */
    onOff(key: string) {
      setSwipes((current) => slidOff(current, key));
      setSwiped((all) => {
        const rest = { ...all };
        delete rest[key];
        return rest;
      });
    },
    resetToken: (key: string) => settled.back[key] ?? 0,
    /**
     * Before the swipe, whether the card's close `asks`; after it, whether it asked. A card whose
     * Tab or Pane has left gives up its place once it is off.
     */
    keepsPlace: (key: string, asks: boolean) =>
      settled.aside.includes(key) ? settled.kept.includes(key) : keys.includes(key) && asks,
  };
}
