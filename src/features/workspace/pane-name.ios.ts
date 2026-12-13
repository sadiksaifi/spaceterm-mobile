import { measureSwiftUI } from "@/modules/text-metrics";

import type { NameBand } from "./canvas";
import { useNameBand } from "./name-band";

/** The font of a tile's name, which the space under the tile is measured in. */
export const PANE_NAME_FONT = { textStyle: "subheadline", weight: "medium" } as const;

const measure = (names: readonly string[]) =>
  measureSwiftUI(PANE_NAME_FONT.textStyle, PANE_NAME_FONT.weight, names);

export function usePaneNameBand(names: readonly string[]): NameBand {
  return useNameBand(names, measure);
}
