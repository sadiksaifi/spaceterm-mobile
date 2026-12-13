import { requireNativeModule } from "expo";

/**
 * The height of a line of a system text style, in points or dp: at the text size the person chose
 * in the system's settings, and at the system's default size.
 */
export type LineHeight = { current: number; standard: number };

type TextMetricsModule = {
  lineHeight(
    ...style: [textStyle: string, weight: string] | [fontSize: number, lineHeight: number]
  ): LineHeight;
};

const native = () => requireNativeModule<TextMetricsModule>("SpaceTermTextMetrics");

/** A line of SwiftUI text in `textStyle`, such as `subheadline`, at `weight`, such as `medium`. */
export function swiftUILineHeight(textStyle: string, weight: string): LineHeight {
  return native().lineHeight(textStyle, weight);
}

/** A line of Compose text set at `fontSize` with `lineHeight`, both in sp. */
export function composeLineHeight(fontSize: number, lineHeight: number): LineHeight {
  return native().lineHeight(fontSize, lineHeight);
}
