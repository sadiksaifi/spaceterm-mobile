import { measureSwiftUI, textSizeRevision } from "@/modules/text-metrics";

import type { NameBand } from "./canvas";
import { useNameBand, type NameMeasure } from "./name-band";
import type { NamedTile } from "./pane-name";

/** The font of a tile's name, which the space under the tile is measured in. */
export const PANE_NAME_FONT = { textStyle: "subheadline", weight: "medium" } as const;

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
};

export function usePaneNameBand(tiles: readonly NamedTile[]): NameBand {
  return useNameBand(
    tiles.map(({ name, width }) => ({ text: name, width })),
    measure,
  );
}
