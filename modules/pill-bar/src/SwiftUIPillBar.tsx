import type { CommonViewModifierProps } from "@expo/ui/swift-ui";
import { createViewModifierEventListener } from "@expo/ui/swift-ui/modifiers";
import { requireNativeView } from "expo";

export type Pill = { key: string; name: string };

/** A round glass button beside the pills, which acts on a tap. */
export type BarButton = {
  /** An SF Symbol. */
  systemImage: string;
  label: string;
  disabled?: boolean;
  /**
   * Whether a tap on its place counts while a sheet on its way down still covers it. The system
   * gives that tap to the sheet, which acts on none.
   */
  underSheet?: boolean;
  onPress: () => void;
};

type NativeButton = Omit<BarButton, "onPress">;

export type PillBarProps = CommonViewModifierProps & {
  pills: readonly Pill[];
  /**
   * What the pills are of. Those of another row come in placed, not moving from this row's, and
   * the buttons stay, so a touch on one lasts through the change.
   */
  row?: string;
  selected: string;
  leading?: BarButton;
  trailing?: BarButton;
  /** The bar's distance from the bottom edge and from the sides. */
  bottom?: number;
  side?: number;
  /** A tap or a drag picked the pill `key`. */
  onSelect: (key: string) => void;
  /** A tap on the selected pill, `key`. */
  onReselect?: (key: string) => void;
};

type NativeProps = CommonViewModifierProps & {
  pills: readonly Pill[];
  row?: string;
  selected: string;
  leading?: NativeButton;
  trailing?: NativeButton;
  bottom?: number;
  side?: number;
  onSelect: (event: { nativeEvent: { key: string } }) => void;
  onReselect: (event: { nativeEvent: { key: string } }) => void;
  onLeading: () => void;
  onTrailing: () => void;
};

const NativePillBar = requireNativeView<NativeProps>("SpaceTermPillBar", "PillBarView");

/**
 * Pills in the system's tab bar with one highlighted, between optional round buttons, for SwiftUI
 * inside an Expo UI `Host`. The pills share the width when every name fits, and scroll otherwise.
 * A tap or a drag of the highlight picks a pill, and a tap on the selected pill reports
 * `onReselect`. While the highlight is held, the pills take the buttons' room.
 */
export function PillBar({
  modifiers,
  leading,
  trailing,
  onSelect,
  onReselect,
  ...rest
}: PillBarProps) {
  return (
    <NativePillBar
      modifiers={modifiers}
      {...(modifiers ? createViewModifierEventListener(modifiers) : undefined)}
      {...rest}
      leading={leading && native(leading)}
      trailing={trailing && native(trailing)}
      onSelect={({ nativeEvent }) => onSelect(nativeEvent.key)}
      onReselect={({ nativeEvent }) => onReselect?.(nativeEvent.key)}
      onLeading={() => leading?.onPress()}
      onTrailing={() => trailing?.onPress()}
    />
  );
}

/** The button without its callback, which the native view cannot take. */
function native({ systemImage, label, disabled, underSheet }: BarButton): NativeButton {
  return { systemImage, label, disabled, underSheet };
}
