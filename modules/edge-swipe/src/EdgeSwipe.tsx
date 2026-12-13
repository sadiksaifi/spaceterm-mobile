import { requireNativeModule, requireNativeView, type EventSubscription } from "expo";
import type { ColorValue, ViewProps } from "react-native";

/**
 * A swipe as the view reports it. `start`: the view holds its screen, whose picture follows the
 * finger over the screen under it. `end`, as the finger lifts: `out` says the swipe was let go far
 * or fast enough to take the screen away. A `held` screen is on its way by then, gone or back into
 * place, with nothing left to ask of it. A swipe that could hold nothing reports no `start`, and
 * its `end` leaves what `out` does to the app.
 */
export type EdgeSwipeEvent = { phase: "start" } | { phase: "end"; held: boolean; out: boolean };

/**
 * Its children, and the swipe right that starts within `edge` points of the screen's left edge,
 * which takes the screen the view is in back to the one under it. With no `edge` it takes no
 * swipe. The view moves the screen itself, natively: a picture of the screen follows the finger,
 * then shrinks into the `EdgeSwipeTarget` named `target`, or fades with none on screen, or springs
 * back when the swipe is let go short. The part of the screen from `anchor`, its top-left corner in
 * points, at one `scale`th of its size, lands on the target, over `fill` where the target is larger. iOS only.
 */
export const EdgeSwipe = requireNativeView<
  ViewProps & {
    edge?: number;
    target?: string;
    anchor?: { x: number; y: number };
    scale?: number;
    fill?: ColorValue;
    onSwipe?: (event: { nativeEvent: EdgeSwipeEvent }) => void;
  }
>("SpaceTermEdgeSwipe", "EdgeSwipeView");

/**
 * Its children, as the view a screen swiped away by an `EdgeSwipe` with this `name` lands on. Its
 * `anchor` and `scale`, when given, say how the screen lands on it, over the `EdgeSwipe`'s own.
 */
export const EdgeSwipeTarget = requireNativeView<
  ViewProps & { name: string; anchor?: { x: number; y: number }; scale?: number }
>("SpaceTermEdgeSwipe", "EdgeSwipeTargetView");

type EdgeSwipeModule = {
  addListener(event: "onSwipeSettled", listener: () => void): EventSubscription;
};

/**
 * Calls `listener` each time the pictures of the swipes that held a screen come to rest, none left
 * on the move: landed on its target and gone, faded, or sprung back into place. It comes after the
 * last swipe's `end`, once its picture no longer moves. iOS only.
 */
export function addSwipeSettledListener(listener: () => void): EventSubscription {
  return requireNativeModule<EdgeSwipeModule>("SpaceTermEdgeSwipe").addListener(
    "onSwipeSettled",
    listener,
  );
}
