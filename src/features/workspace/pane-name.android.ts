import { measureCompose, textSizeRevision } from "@/modules/text-metrics";

import type { NameBand } from "./canvas";
import { useNameBand, type NameMeasure } from "./name-band";
import type { NamedTile } from "./pane-name";

/** The type of a tile's name, which the bar at the top of the tile is measured in. */
export const PANE_NAME_TYPOGRAPHY = "titleSmall";

/** The space between the shell's leading edge and the name. */
export const PANE_NAME_SIDE = 12;

/**
 * A tile's shell at the default text size: the bar that holds its name and Close, and the inset
 * that keeps the snapshot inside the shell on its other three sides.
 */
export const SHELL = { bar: 40, inset: 4 } as const;

const measure: NameMeasure = {
  key: ({ text, width }) => `${width}\n${text}`,
  measure: (titles) => measureCompose(PANE_NAME_TYPOGRAPHY, titles),
  revision: textSizeRevision,
  // The bar over the snapshot, and the inset under it.
  label: SHELL.bar + SHELL.inset,
};

export function usePaneNameBand(tiles: readonly NamedTile[]): NameBand {
  return useNameBand(
    // Between the shell's leading edge and Close, which is as wide as the bar is tall.
    tiles.map(({ name, width }) => ({ text: name, width: width - PANE_NAME_SIDE - SHELL.bar })),
    measure,
  );
}
