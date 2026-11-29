import type { PrimitiveBaseProps } from "@expo/ui/jetpack-compose";
import {
  createModifierWithEventListener,
  createViewModifierEventListener,
} from "@expo/ui/jetpack-compose/modifiers";
import { requireNativeView } from "expo";
import type { ReactNode } from "react";

export type SwipeGridProps = PrimitiveBaseProps & {
  /** The space between the two columns. */
  spacing?: number;
  /** The space between rows. */
  rowSpacing?: number;
  /** Expo UI Jetpack Compose views, two to a row. Give each a stable `key`. */
  children?: ReactNode;
};

export type SwipeToCloseProps = PrimitiveBaseProps & {
  /** A card that is off does not move. @default true */
  enabled?: boolean;
  /** Called when a swipe toward the start edge closes the card. The card stays aside. */
  onSwipe?: () => void;
  /** Each new value puts a card that went aside back. */
  resetToken?: number;
  /** The card, as Expo UI Jetpack Compose views. */
  children?: ReactNode;
};

const NativeSwipeGrid = requireNativeView<SwipeGridProps>("SpaceTermSwipeGrid", "SwipeGridView");
const NativeSwipeToClose = requireNativeView<SwipeToCloseProps>(
  "SpaceTermSwipeGrid",
  "SwipeToCloseView",
);

/**
 * Children two to a row, for Compose inside an Expo UI `Host`. When a child leaves or arrives,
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
 * A card that a swipe toward the start edge closes, as a tab card in Chrome's tab grid. It
 * follows the finger and fades, and past Material's threshold it stays aside until the next
 * `resetToken`. Short of that it springs back.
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

/** A TalkBack action named `label`, the swipe's twin on the card itself. */
export const closeAction = (label: string, onClose: () => void) =>
  createModifierWithEventListener("spaceTermCloseAction", onClose, { label });
