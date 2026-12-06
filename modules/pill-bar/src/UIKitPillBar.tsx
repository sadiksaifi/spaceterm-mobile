import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

export type Pill = {
  key: string;
  name: string;
  /**
   * Work to show before the name: a ring filling to `percent` of 100 for busy work, the activity
   * indicator for indeterminate work, and a mark for an error or a pause.
   */
  progress?: { kind: "busy" | "error" | "paused"; percent: number } | { kind: "indeterminate" };
  /** What VoiceOver says of `progress`. */
  status?: string;
};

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

export type PillBarProps = Pick<ViewProps, "style"> & {
  pills: readonly Pill[];
  /**
   * What the pills are of. Those of another row come in placed, not moving from this row's, and
   * the buttons stay, so a touch on one lasts through the change.
   */
  row?: string;
  selected: string;
  leading?: BarButton;
  trailing?: BarButton;
  /** A tap or a drag picked the pill `key`. */
  onSelect: (key: string) => void;
  /** A tap on the selected pill, `key`. */
  onReselect?: (key: string) => void;
};

type NativeProps = Pick<ViewProps, "style"> & {
  pills: readonly Pill[];
  row?: string;
  selected: string;
  leading?: NativeButton;
  trailing?: NativeButton;
  onSelect: (event: { nativeEvent: { key: string } }) => void;
  onReselect: (event: { nativeEvent: { key: string } }) => void;
  onLeading: () => void;
  onTrailing: () => void;
};

const NativePillBar = requireNativeView<NativeProps>("SpaceTermPillBar");

/**
 * Pills in a glass capsule with one highlighted, between optional round buttons, drawn by UIKit.
 * Its style gives the bar's place and its height, which is the buttons' size. The pills share the
 * width when every name fits, and scroll otherwise. A tap or a drag of the highlight picks a pill,
 * and a tap on the selected pill reports `onReselect`. While the highlight is held, it lifts into
 * a lens and the capsule takes the buttons' room. iOS only.
 */
export function PillBar({ leading, trailing, onSelect, onReselect, ...rest }: PillBarProps) {
  return (
    <NativePillBar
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
