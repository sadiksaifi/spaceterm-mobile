import type { CommonViewModifierProps } from "@expo/ui/swift-ui";
import {
  createModifierWithEventListener,
  createViewModifierEventListener,
} from "@expo/ui/swift-ui/modifiers";
import { requireNativeView } from "expo";
import type { ReactNode } from "react";

export type SwipeGridProps = CommonViewModifierProps & {
  /** The space between the two columns. */
  spacing?: number;
  /** The space between rows. */
  rowSpacing?: number;
  /** Expo UI SwiftUI views, two to a row. Give each a stable `key`. */
  children?: ReactNode;
};

export type SwipeToCloseProps = CommonViewModifierProps & {
  /** A card that is off does not move. @default true */
  enabled?: boolean;
  /** Called when a swipe toward the leading edge closes the card. The card stays aside. */
  onSwipe?: () => void;
  /** Each new value puts a card that went aside back. */
  resetToken?: number;
  /** The card, as Expo UI SwiftUI views. */
  children?: ReactNode;
};

const NativeSwipeGrid = requireNativeView<SwipeGridProps>("SpaceTermSwipeGrid", "SwipeGridView");
const NativeSwipeToClose = requireNativeView<SwipeToCloseProps>(
  "SpaceTermSwipeGrid",
  "SwipeToCloseView",
);

/**
 * Children two to a row, for SwiftUI inside an Expo UI `Host`. When a child leaves or arrives,
 * the others slide to their new places.
 */
export function SwipeGrid({ modifiers, ...props }: SwipeGridProps) {
  return (
    <NativeSwipeGrid
      {...props}
      modifiers={modifiers}
      {...(modifiers ? createViewModifierEventListener(modifiers) : undefined)}
    />
  );
}

/**
 * A card that a drag toward the leading edge closes, as a tab card in Safari's tab overview. It
 * follows the finger, and past the threshold or after a fling it slides off and stays aside until
 * the next `resetToken`. Short of that it springs back.
 */
export function SwipeToClose({ modifiers, ...props }: SwipeToCloseProps) {
  return (
    <NativeSwipeToClose
      {...props}
      modifiers={modifiers}
      {...(modifiers ? createViewModifierEventListener(modifiers) : undefined)}
    />
  );
}

/** A VoiceOver action named `label`, the swipe's twin for a card that is one element. */
export const closeAction = (label: string, onClose: () => void) =>
  createModifierWithEventListener("spaceTermCloseAction", onClose, { label });
