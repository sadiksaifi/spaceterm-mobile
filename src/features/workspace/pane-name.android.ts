import { useWindowDimensions } from "react-native";

import { composeLineHeight } from "@/modules/text-metrics";

import { nameBand } from "./canvas";

/**
 * The type of a tile's name, which the space under the tile is measured in: Material's Title Small,
 * 14 sp on lines of 20 sp.
 */
export const PANE_NAME_TYPE = { typography: "titleSmall", fontSize: 14, lineHeight: 20 } as const;

const bands = new Map<number, number>();

export function usePaneNameBand(): number {
  // The font scale changes with the text size, which the line is measured at.
  const { fontScale } = useWindowDimensions();
  let band = bands.get(fontScale);
  if (band === undefined) {
    band = nameBand(composeLineHeight(PANE_NAME_TYPE.fontSize, PANE_NAME_TYPE.lineHeight));
    bands.set(fontScale, band);
  }
  return band;
}
