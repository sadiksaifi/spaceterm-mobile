import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

/** The Terminal Theme, as `#rrggbb`: the 8 normal and 8 bright ANSI colors. */
export type TerminalColors = {
  background: string;
  foreground: string;
  cursor: string;
  normal: readonly string[];
  bright: readonly string[];
};

export type TerminalProps = Pick<ViewProps, "style"> & {
  machineId: string;
  workspaceId: string;
  paneId: string;
  colors: TerminalColors;
  /** In points. */
  fontSize: number;
  /**
   * Where the grid lies, in points: `top` and `bottom` are what the bars over the view cover, and
   * the grid lies `lead` below the header, less above it, `vertical` above the bar and clear of the
   * keyboard, and `horizontal` in from the sides. The lines run on under the bars, and fade out
   * above the grid's top.
   */
  inset: { horizontal: number; vertical: number; top: number; bottom: number; lead: number };
  /** Whether a tap raises the keyboard. While false, the keyboard goes down. */
  active: boolean;
  /** What VoiceOver says for raising the keyboard. */
  keyboardLabel: string;
  /**
   * The words of the alert before a paste that could run commands: `lines` explains a paste of
   * several lines, `risky` one that can change how the terminal behaves too.
   */
  pasteText: { title: string; lines: string; risky: string; confirm: string; cancel: string };
};

/**
 * iOS only. A Pane's live terminal, drawn and typed into natively: the screens, the keys and the
 * connection never pass through JavaScript. It draws nothing until the Pane's first screen
 * arrives, nor once the Pane has no Terminal Session, so what is behind it shows then.
 */
export const Terminal = requireNativeView<TerminalProps>("SpaceTermTerminal");
