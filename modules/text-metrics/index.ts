import { requireNativeModule, type EventSubscription } from "expo";

/**
 * How high a line of a system text style is, in points or dp, at the text size the person chose
 * in the system's settings and at the system's default size, with the texts it was measured for.
 * `current` is the line's height at the chosen size; on iOS a line is as high as the tallest font
 * it takes, a fallback font for another script included. Android keeps the style's line height
 * for every script, so a taller font draws past the line: by `above` and `below` at most.
 */
export type NameMetrics = { current: number; standard: number; above: number; below: number };

type TextMetricsModule = {
  measure(
    ...args:
      | [textStyle: string, weight: string, texts: string[]]
      | [typography: string, texts: string[]]
  ): NameMetrics;
  addListener(event: "onTextSizeChange", listener: () => void): EventSubscription;
};

// Asked for when used, so code that only imports this module needs no native module.
const native = () => requireNativeModule<TextMetricsModule>("SpaceTermTextMetrics");

/** Lines of SwiftUI text in `textStyle`, such as `subheadline`, at `weight`, such as `medium`. */
export function measureSwiftUI(
  textStyle: string,
  weight: string,
  texts: readonly string[],
): NameMetrics {
  return native().measure(textStyle, weight, [...texts]);
}

/** Lines of Compose text in Material's `typography`, such as `titleSmall`. */
export function measureCompose(typography: string, texts: readonly string[]): NameMetrics {
  return native().measure(typography, [...texts]);
}

/**
 * Calls `listener` each time the text size changes, once the measures above give the new size.
 * The system tells the module itself, so a measure taken as `listener` runs is never of the size
 * before, however React Native's own news of the change is ordered with it.
 */
export function addTextSizeListener(listener: () => void): EventSubscription {
  return native().addListener("onTextSizeChange", listener);
}
