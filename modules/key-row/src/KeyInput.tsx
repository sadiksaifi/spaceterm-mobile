import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

/** The input modes a terminal turns on and off, which change what some keys send. */
export type TerminalModes = {
  /** DECCKM: unmodified arrows, Home and End send SS3 sequences. */
  applicationCursor?: boolean;
  /** Pasted text comes between the bracketed paste markers. */
  bracketedPaste?: boolean;
};

type NativeProps = Pick<ViewProps, "style" | "accessibilityLabel" | "accessibilityHint"> & {
  active?: boolean;
  modes?: TerminalModes;
  onSend?: (event: { nativeEvent: { bytes: number[] } }) => void;
};

const NativeKeyInput = requireNativeView<NativeProps>("SpaceTermKeyRow");

export type KeyInputProps = Pick<
  ViewProps,
  "style" | "accessibilityLabel" | "accessibilityHint"
> & {
  /** Whether a tap raises the keyboard. While false, the keyboard goes down. Defaults to true. */
  active?: boolean;
  /** The terminal's input modes, as it last set them. All off if not given. */
  modes?: TerminalModes;
  /** The bytes a key sent, as a terminal reads them. */
  onSend?: (bytes: number[]) => void;
};

/**
 * Where a terminal takes its keys: a tap raises the system keyboard with the key row over it,
 * drawn natively. Every key, from the row, the system keyboard or a hardware keyboard, reports the
 * bytes it sends, with the row's modifiers applied.
 */
export function KeyInput({ onSend, ...rest }: KeyInputProps) {
  return <NativeKeyInput {...rest} onSend={({ nativeEvent }) => onSend?.(nativeEvent.bytes)} />;
}
