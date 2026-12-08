import {
  createModifier,
  createModifierWithEventListener,
} from "@expo/ui/jetpack-compose/modifiers";
import type { ColorValue } from "react-native";

/**
 * Caps the view's width at `fraction` of the width offered. In a Row, a view without `weight`
 * is offered the Row's width, so the cap keeps room for its weighted siblings.
 */
export const maxWidthFraction = (fraction: number) =>
  createModifier("maxWidthFraction", { fraction });

/** Marks the view as a heading, so TalkBack can move between headings. */
export const heading = () => createModifier("heading", {});

/** Hides the view and its content from TalkBack, for a view that only shows what its parent says. */
export const hiddenFromAccessibility = () => createModifier("hiddenFromAccessibility", {});

/**
 * Reports the view to TalkBack as a radio button, selected or not, for a row that chooses on a
 * tap and also takes touch and hold, which Expo UI's `selectable` leaves out.
 */
export const radioSelected = (selected: boolean) => createModifier("radioSelected", { selected });

/** Reports the view to TalkBack as disabled, for a dimmed row that takes no taps. */
export const disabled = () => createModifier("disabled", {});

/** Padding on the screen's left and right in both directions, for content that stays left to right. */
export const absolutePadding = (left: number, top: number, right: number, bottom: number) =>
  createModifier("absolutePadding", { left, top, right, bottom });

/**
 * In a Row, measures the view after its siblings and gives it at most the width they leave, so a
 * long text truncates before it pushes a sibling out. Unlike `weight`, it does not fill that width.
 */
export const shrinkToFit = () => createModifier("shrinkToFit", {});

/**
 * A border of `width` in `color`, drawn in a rounded rectangle of `corner` radius. Expo UI's
 * `border` draws a rectangle, which a rounded `clip` cuts at the corners.
 */
export const roundedBorder = (width: number, color: ColorValue, corner: number) =>
  createModifier("roundedBorder", { width, color, corner });

/**
 * A key on a hardware keyboard, by its name in Android's `KEYCODE_` constants without the prefix,
 * such as `ESCAPE` or `G`, pressed with exactly the modifiers set here. Android keeps every chord
 * with Meta for itself, so a shortcut has none.
 */
export type KeyShortcut<Name extends string> = {
  name: Name;
  key: string;
  ctrl?: boolean;
  shift?: boolean;
};

/**
 * Takes a hardware keyboard's `shortcuts` before the view, as a text field would type or ignore
 * them, and calls `onShortcut` with the name of each one pressed. Several may share a name.
 */
export const keyShortcuts = <Name extends string>(
  shortcuts: readonly KeyShortcut<Name>[],
  onShortcut: (name: Name) => void,
) =>
  createModifierWithEventListener("keyShortcuts", ({ name }: { name: Name }) => onShortcut(name), {
    shortcuts,
  });
