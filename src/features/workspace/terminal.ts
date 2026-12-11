import { useMemo } from "react";
import { useColorScheme } from "react-native";

import { cellSize, type CellSize } from "@/modules/terminal";

import type { TerminalColors } from "@/shared/preferences/model";
import { themeInUse } from "@/shared/preferences/in-use";
import { usePreferences } from "@/shared/preferences/provider";

/** The colors of the Terminal Theme in use, which a Pane's snapshot is drawn with. */
export function useTerminalColors(): TerminalColors {
  return themeInUse(usePreferences(), useColorScheme()).colors;
}

/** The live terminal's font size, in points, which a Pane's snapshot on iOS is drawn at too. */
export function useTerminalFontSize(): number {
  return usePreferences().fontSize;
}

/** A cell of the live terminal on the page at `fontSize`, which a tile sizes its snapshot by. */
export function usePageCell(fontSize: number): CellSize {
  return useMemo(() => cellSize(fontSize), [fontSize]);
}
