import type { PrimitiveBaseProps } from "@expo/ui/jetpack-compose";
import { createViewModifierEventListener } from "@expo/ui/jetpack-compose/modifiers";
import { requireNativeView } from "expo";
import type { ReactNode } from "react";

export type Pill = { key: string; name: string };

export type PillBarProps = PrimitiveBaseProps & {
  pills: readonly Pill[];
  selected: string;
  /** The bar's distance from the bottom edge and from the sides. */
  bottom?: number;
  side?: number;
  /** `PillBar.Leading` and `PillBar.Trailing`. */
  children?: ReactNode;
  /** A tap or a drag picked the pill `key`. */
  onSelect: (key: string) => void;
  /** A tap on the selected pill, `key`. */
  onReselect?: (key: string) => void;
};

type NativeProps = Omit<PillBarProps, "onSelect" | "onReselect"> & {
  onPillSelect: (event: { nativeEvent: { key: string } }) => void;
  onPillReselect: (event: { nativeEvent: { key: string } }) => void;
};

const NativePillBar = requireNativeView<NativeProps>("SpaceTermPillBar", "PillBarView");

const NativeSlot = requireNativeView<{ slotName: string; children: ReactNode }>(
  "ExpoUI",
  "SlotView",
);

/**
 * Pills in a capsule with the selected one on an indicator, between the leading and trailing
 * views, for Jetpack Compose inside an Expo UI `Host`. The pills share the width when every name
 * fits, and scroll by themselves otherwise. A tap or a sideways drag of the indicator picks a
 * pill, and a tap on the selected pill reports `onReselect`.
 */
export function PillBar({ modifiers, onSelect, onReselect, ...rest }: PillBarProps) {
  return (
    <NativePillBar
      modifiers={modifiers}
      {...(modifiers ? createViewModifierEventListener(modifiers) : undefined)}
      {...rest}
      onPillSelect={({ nativeEvent }) => onSelect(nativeEvent.key)}
      onPillReselect={({ nativeEvent }) => onReselect?.(nativeEvent.key)}
    />
  );
}

/** The view at the start of the bar. */
PillBar.Leading = function Leading({ children }: { children: ReactNode }) {
  return <NativeSlot slotName="leading">{children}</NativeSlot>;
};

/** The view at the end of the bar. */
PillBar.Trailing = function Trailing({ children }: { children: ReactNode }) {
  return <NativeSlot slotName="trailing">{children}</NativeSlot>;
};
