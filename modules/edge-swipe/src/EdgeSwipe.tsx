import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { ViewProps } from "react-native";

/**
 * A swipe as it goes: where the touch landed in the view, then how far it has moved from there,
 * then how far and how fast as it lifts. `cancelled` says the system took the touch away, and
 * `taken` that a swipe of the system's own moves the view's stack as this one ends.
 */
export type EdgeSwipeEvent =
  | { phase: "start"; x: number; y: number; dx: number; dy: number }
  | { phase: "move"; dx: number; dy: number }
  | {
      phase: "end";
      dx: number;
      dy: number;
      vx: number;
      vy: number;
      cancelled: boolean;
      taken: boolean;
    };

export type EdgeSwipeRef = {
  /**
   * Starts the pop of the screen the view is in and holds it at its start: the screen under it is
   * put in the window, under this one, and stays until `finish`. Resolves `false`, and starts
   * nothing, with no screen under it or a transition under way.
   */
  hold: () => Promise<boolean>;
  /** Ends the pop `hold` started: the screen leaves at once, or stays when `cancelled`. */
  finish: (cancelled: boolean) => Promise<void>;
  /**
   * How the system's own swipe on the view's screen ends, as the finger lifts: `true` when it is
   * let go short and the screen starts back, `false` when the screen leaves. Asked after the
   * view saw that swipe end, it resolves at once. `null` with no transition of the stack under
   * way. The stack reports either end only once the screen is back in place or gone, half a
   * second or more after the lift.
   */
  letGo: () => Promise<boolean | null>;
};

/**
 * Its children, and a swipe right that starts within `edge` points of the screen's left edge.
 * With no `edge` it takes no swipe. It reports the swipe and takes it from nothing but a scroll
 * inside it: a swipe of the system's own on the same screen goes on. iOS only.
 */
export const EdgeSwipe = requireNativeView<
  ViewProps & {
    ref?: Ref<EdgeSwipeRef>;
    edge?: number;
    onSwipe?: (event: { nativeEvent: EdgeSwipeEvent }) => void;
  }
>("SpaceTermEdgeSwipe");
