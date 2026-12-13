import { measureCompose, textSizeRevision } from "@/modules/text-metrics";

import type { NameBand } from "./canvas";
import { useNameBand, type NameMeasure } from "./name-band";
import type { NamedTile } from "./pane-name";

/** The type of a tile's name, which the space under the tile is measured in. */
export const PANE_NAME_TYPOGRAPHY = "titleSmall";

/** The space between a tile's edges and its name on either side. */
export const PANE_NAME_SIDE = 4;

const measure: NameMeasure = {
  key: ({ text, width }) => `${width}\n${text}`,
  measure: (titles) => measureCompose(PANE_NAME_TYPOGRAPHY, titles),
  revision: textSizeRevision,
};

export function usePaneNameBand(tiles: readonly NamedTile[]): NameBand {
  return useNameBand(
    tiles.map(({ name, width }) => ({ text: name, width: width - 2 * PANE_NAME_SIDE })),
    measure,
  );
}
