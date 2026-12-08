import type { PrimitiveBaseProps } from "@expo/ui/jetpack-compose";
import { createViewModifierEventListener } from "@expo/ui/jetpack-compose/modifiers";
import { requireNativeView } from "expo";

import type { NativeScreenRun } from "@/modules/libspaceterm";

import type { TerminalColors } from "./Terminal";

export type TerminalSnapshotProps = PrimitiveBaseProps & {
  /** A Pane's last screen, each row's runs as libspaceterm gives them. */
  rows: readonly (readonly NativeScreenRun[])[];
  /** The columns the Machine sent the screen at. */
  columns: number;
  colors: TerminalColors;
  /** The live terminal's font size, in density-independent pixels. */
  fontSize: number;
  /**
   * The height the live terminal's grid fills on the page, on whole pixels. The rows stretch to
   * fill it as the live terminal's do.
   */
  gridHeight: number;
  /** How many times smaller than the page the snapshot draws: 1 on the page. */
  scale: number;
  /** Where the first row and column start, in the snapshot's density-independent pixels. */
  inset: { top: number; left: number };
  /** On the page, the top app bar's color, which the gap above the rows fades from as the live terminal's does. */
  fade?: string;
};

const NativeTerminalSnapshot = requireNativeView<TerminalSnapshotProps>(
  "SpaceTermTerminal",
  "TerminalSnapshotView",
);

/**
 * Android only, inside an `@expo/ui` `Host`. A Pane's last screen drawn as its live terminal draws
 * its lines on the page, `scale` times smaller, from its top-left and cut at its edges. TalkBack
 * reads what its modifiers say.
 */
export function TerminalSnapshot({ modifiers, ...props }: TerminalSnapshotProps) {
  return (
    <NativeTerminalSnapshot
      {...props}
      modifiers={modifiers}
      {...(modifiers ? createViewModifierEventListener(modifiers) : undefined)}
    />
  );
}
