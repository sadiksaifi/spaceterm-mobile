import type { NameBand } from "./canvas";

/** A tile's name and the tile's width, which the name shows in. */
export type NamedTile = { name: string; width: number };

/**
 * The space under a tile for the name of each of `tiles`, at the text size the person chose: see
 * `nameBand`. Implemented per platform in `pane-name.ios.ts` and `pane-name.android.ts`.
 */
export function usePaneNameBand(tiles: readonly NamedTile[]): NameBand;
