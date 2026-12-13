import { useWindowDimensions } from "react-native";

import { swiftUILineHeight } from "@/modules/text-metrics";

import { nameBand } from "./canvas";

/** The font of a tile's name, which the space under the tile is measured in. */
export const PANE_NAME_FONT = { textStyle: "subheadline", weight: "medium" } as const;

const bands = new Map<number, number>();

export function usePaneNameBand(): number {
  // The font scale changes with the text size, which the line is measured at.
  const { fontScale } = useWindowDimensions();
  let band = bands.get(fontScale);
  if (band === undefined) {
    band = nameBand(swiftUILineHeight(PANE_NAME_FONT.textStyle, PANE_NAME_FONT.weight));
    bands.set(fontScale, band);
  }
  return band;
}
