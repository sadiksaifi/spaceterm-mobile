import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

type AccessibleProps = Pick<
  ViewProps,
  "style" | "accessible" | "accessibilityRole" | "accessibilityLabel" | "accessibilityHint"
>;

type NativeProps = AccessibleProps & {
  active?: boolean;
  onSend?: (event: { nativeEvent: { bytes: number[] } }) => void;
};

const NativeKeyInput = requireNativeView<NativeProps>("SpaceTermKeyRow");

export type KeyInputProps = AccessibleProps & {
  /** Whether a tap raises the keyboard. While false, the keyboard goes down. Defaults to true. */
  active?: boolean;
  /**
   * The bytes a key sent, as a terminal reads them, for the echo that stands in for the terminal.
   * The terminal's own native view takes the bytes, and sets the input modes, without JavaScript.
   */
  onSend?: (bytes: number[]) => void;
};

/**
 * Where a terminal takes its keys: a tap raises the system keyboard with the key row over it,
 * drawn natively. Every key, from the row, the system keyboard or a hardware keyboard, reports the
 * bytes it sends, with the row's modifiers applied.
 */
export function KeyInput({ onSend, ...rest }: KeyInputProps) {
  return (
    <NativeKeyInput
      // One element a screen reader activates to raise the keyboard, as a tap does.
      accessible
      accessibilityRole="button"
      {...rest}
      onSend={({ nativeEvent }) => onSend?.(nativeEvent.bytes)}
    />
  );
}
