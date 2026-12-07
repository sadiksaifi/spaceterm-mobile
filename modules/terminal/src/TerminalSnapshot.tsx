import type { CommonViewModifierProps } from "@expo/ui/swift-ui";
import { createViewModifierEventListener } from "@expo/ui/swift-ui/modifiers";
import { requireNativeView } from "expo";
import type { ComponentType } from "react";

import type { NativeScreenRun } from "@/modules/libspaceterm";

import type { TerminalColors } from "./Terminal";

export type TerminalSnapshotProps = CommonViewModifierProps & {
  /** A Pane's last screen, each row's runs as libspaceterm gives them. */
  rows: readonly (readonly NativeScreenRun[])[];
  /** The columns the Machine sent the screen at. */
  columns: number;
  colors: TerminalColors;
  /** The live terminal's font size, in the page's points. */
  fontSize: number;
  /**
   * The height the live terminal's rows fill on the page, in its points. The rows stretch to fill
   * it as the live terminal's do.
   */
  gridHeight: number;
  /** How many times smaller than the page the snapshot draws: 1 on the page. */
  scale: number;
  /** Where the first row and column start, in the snapshot's points. */
  inset: { top: number; left: number };
};

const NativeTerminalSnapshot: ComponentType<TerminalSnapshotProps> = requireNativeView(
  "SpaceTermTerminal",
  "TerminalSnapshotView",
);

/**
 * iOS only, inside an `@expo/ui` `Host`. A Pane's last screen drawn as its live terminal draws its
 * lines on the page, `scale` times smaller, from its top-left and cut at its edges. VoiceOver reads
 * what its modifiers say.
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
