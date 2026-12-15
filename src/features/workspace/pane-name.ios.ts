import { measureSwiftUI, textSizeRevision } from "@/modules/text-metrics";

import type { NameBand } from "./canvas";
import { useNameBand, type NameMeasure } from "./name-band";
import type { NamedTile } from "./pane-name";

/** The font of a tile's name, which the bar at the top of the tile is measured in. */
export const PANE_NAME_FONT = { textStyle: "subheadline", weight: "semibold" } as const;

/**
 * A tile's shell at the default text size: the bar that holds its name and Close, and the inset
 * that keeps the snapshot inside the shell on its other three sides.
 */
export const SHELL = { bar: 36, inset: 4 } as const;

// SwiftUI's line is as tall at any width: see `measureSwiftUI`.
const measure: NameMeasure = {
  key: ({ text }) => text,
  measure: (titles) =>
    measureSwiftUI(
      PANE_NAME_FONT.textStyle,
      PANE_NAME_FONT.weight,
      titles.map(({ text }) => text),
    ),
  revision: textSizeRevision,
  // The bar over the snapshot, and the inset under it.
  label: SHELL.bar + SHELL.inset,
};

export function usePaneNameBand(tiles: readonly NamedTile[]): NameBand {
  return useNameBand(
    tiles.map(({ name, width }) => ({ text: name, width })),
    measure,
  );
}
