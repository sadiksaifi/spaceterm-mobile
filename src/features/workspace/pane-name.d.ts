import type { NameBand } from "./canvas";

/**
 * The space under a tile for the name of each Pane named in `names`, at the text size the person
 * chose: see `nameBand`. Implemented per platform in `pane-name.ios.ts` and
 * `pane-name.android.ts`.
 */
export function usePaneNameBand(names: readonly string[]): NameBand;
