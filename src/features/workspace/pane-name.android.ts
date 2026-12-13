import { measureCompose } from "@/modules/text-metrics";

import type { NameBand } from "./canvas";
import { useNameBand } from "./name-band";

/** The type of a tile's name, which the space under the tile is measured in. */
export const PANE_NAME_TYPOGRAPHY = "titleSmall";

const measure = (names: readonly string[]) => measureCompose(PANE_NAME_TYPOGRAPHY, names);

export function usePaneNameBand(names: readonly string[]): NameBand {
  return useNameBand(names, measure);
}
