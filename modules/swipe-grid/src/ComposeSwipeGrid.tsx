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
  /** Each child's height as a share of its width. Each child is half as wide as the grid. */
  aspect?: number;
  /** Expo UI Jetpack Compose views, two to a row, each filling its place. Give each a stable `key`. */
  children?: ReactNode;
};

export type SwipeToCloseProps = PrimitiveBaseProps & {
  /** A card that is off does not move. @default true */
  enabled?: boolean;
  /** Called when a swipe to the left closes the card. The card stays aside. */
  onSwipe?: () => void;
  /** Each new value puts a card that went aside back. */
  resetToken?: number;
  /**
   * The card keeps its place while it is aside, so the other cards stay where they are until it
   * leaves the list. For a close that asks first, so the alert's card keeps its slot.
   */
  keepsPlace?: boolean;
  /** The card's corner radius, for the shadow it casts while it is picked up. */
  cornerRadius?: number;
  /** The card, as Expo UI Jetpack Compose views. */
  children?: ReactNode;
};

const NativeSwipeGrid = requireNativeView<SwipeGridProps>("SpaceTermSwipeGrid", "SwipeGridView");
const NativeSwipeToClose = requireNativeView<SwipeToCloseProps>(
  "SpaceTermSwipeGrid",
  "SwipeToCloseView",
);

/**
 * Children two to a row, for Compose inside an Expo UI `Host`, sized from the width the grid is
 * given. When a child leaves or arrives, or a card went off, the others slide to their new
 * places.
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
 * A card that a swipe to the left closes, as a tab card in Chrome's tab grid. It rises to
 * Material's dragged elevation, follows the finger and fades, and past Material's threshold it
 * stays aside until the next `resetToken`. Short of that it springs back.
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
