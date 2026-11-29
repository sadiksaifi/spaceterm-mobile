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
  /** Called as a swipe to the left lets go of the card to close it. The card stays aside. */
  onSwipe?: () => void;
  /** Called once the card that went aside is off the screen, or faded out. */
  onOff?: () => void;
  /** Each new value puts a card that went aside back. */
  resetToken?: number;
  /**
   * Which card this is. React Native reuses a native view for another card, sometimes in the same
   * update, and a new value starts the card at rest.
   */
  cardKey?: string;
  /**
   * The card keeps its place while it is aside, so the other cards stay where they are until it
   * leaves the list. For a close that asks first, so the alert's card keeps its slot.
   */
  keepsPlace?: boolean;
  /** The card, as Expo UI SwiftUI views. */
  children?: ReactNode;
};

const NativeSwipeGrid = requireNativeView<SwipeGridProps>("SpaceTermSwipeGrid", "SwipeGridView");
const NativeSwipeToClose = requireNativeView<SwipeToCloseProps>(
  "SpaceTermSwipeGrid",
  "SwipeToCloseView",
);

/**
 * Children two to a row, for SwiftUI inside an Expo UI `Host`. When a child leaves or arrives, or
 * a card went off, the others slide to their new places.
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
 * A card that a drag to the left picks up and closes, as a tab card in Safari's tab overview. It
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

/**
 * Makes the card one VoiceOver element: a button named `label` that opens it, with an action named
 * `closeLabel` that runs `onClose`, the swipe's twin. Put it on a view that forwards modifier
 * events, such as `ZStack`: Expo UI's `ContextMenu` drops them.
 */
export const cardAccessibility = (
  label: string,
  closeLabel: string,
  onOpen: () => void,
  onClose: () => void,
) =>
  createModifierWithEventListener(
    "spaceTermCardAccessibility",
    ({ action }: { action: "open" | "close" }) => (action === "close" ? onClose() : onOpen()),
    { label, closeLabel },
  );
