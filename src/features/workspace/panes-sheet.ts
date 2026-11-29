import { useRef, useState } from "react";

import type { Tab } from "@/shared/machines/model";

import { useSwipeToClose, type SwipeCard } from "./swipe-close";
import type { TabCommands } from "./use-tab-commands";

/**
 * Whether swiping `card` away closes the Panes sheet of `tab` once the card is off. Closing a
 * Tab's last Pane closes the Tab, and a close that asks nothing went out with the swipe, so the
 * sheet does not wait for the Machine. If the Machine refuses, the Tab stays in the grid and the
 * failure shows there.
 */
export function endsSheet(tab: Tab, card: SwipeCard): boolean {
  return tab.panes.length === 1 && tab.panes[0].id === card.key && !card.asks;
}

/**
 * The Panes sheet of `tab`, with swipe to close on its `cards`. `within` is the Workspace on the
 * screen while its Machine is connected, else `null`. After a swipe that `endsSheet`, the sheet
 * closes as the card reports `onOff`. If the Machine removes the Tab before then, `shown` keeps
 * the Tab until the card is off or let go, unless `within` changes first.
 */
export function usePanesSheet<T extends SwipeCard>(
  tab: Tab | null,
  cards: readonly T[],
  commands: Pick<TabCommands, "closing" | "closePanes" | "newPane">,
  within: string | null,
) {
  const [last, setLast] = useState<{ within: string; tab: Tab } | null>(null);
  const kept = tab ?? (last !== null && last.within === within ? last.tab : null);
  const swipes = useSwipeToClose(
    cards,
    // Closing the last Pane closes its Tab, which may ask first.
    (key) => commands.closing(key) || (tab !== null && commands.closing(tab.id)),
    kept === null ? "" : `${within}/${kept.id}`,
  );
  const shown = tab ?? (swipes.shown.length > 0 ? kept : null);
  const next = shown === null || within === null ? null : { within, tab: shown };
  if (next?.tab !== last?.tab || next?.within !== last?.within) setLast(next);
  // The card whose slide off closes the sheet.
  const ending = useRef<string | null>(null);
  return {
    /** The Tab the sheet shows, or `null` once it closes. */
    shown,
    swipes: {
      ...swipes,
      onSwipe(card: T, index: number) {
        ending.current = tab !== null && endsSheet(tab, card) ? card.key : null;
        swipes.onSwipe(card, index);
      },
      onOff(key: string) {
        swipes.onOff(key);
        if (ending.current !== key) return;
        ending.current = null;
        setLast(null);
        commands.closePanes();
      },
    },
    /** New Pane, while the Machine lists the Tab. */
    onAdd: tab === null ? undefined : () => commands.newPane(tab),
    /** For a sheet the person closed. */
    dismiss: () => setLast(null),
  };
}
