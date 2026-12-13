import { requireNativeModule, type EventSubscription } from "expo";

/**
 * How much height one title takes on its one line, in points or dp, at the text size the person
 * chose in the system's settings, the fonts it falls back to for another script included.
 * `height` runs from the highest any of its glyphs reaches to the lowest; `above` is how far that
 * is above the top of the line the renderer gives the text, as Android keeps one line height for
 * every script and a taller font draws past it.
 */
export type TitleLine = { height: number; above: number };

/**
 * The lines of some titles, at the system's text size as of `revision`, with the line of the text
 * style at the system's default size, `standard`. `revision` counts the changes of the text size
 * the module has heard of, so a measure taken at one revision can be told from one at another.
 */
export type TitleMetrics = { revision: number; standard: number; lines: TitleLine[] };

/** A title to measure, and the width it has to show in. */
export type Title = { text: string; width: number };

type TextMetricsModule = {
  measure(
    ...args:
      | [textStyle: string, weight: string, texts: string[]]
      | [typography: string, titles: Title[]]
  ): TitleMetrics;
  revision(): number;
  addListener(event: "onTextSizeChange", listener: () => void): EventSubscription;
};

// Asked for when used, so code that only imports this module needs no native module.
const native = () => requireNativeModule<TextMetricsModule>("SpaceTermTextMetrics");

/**
 * Lines of SwiftUI text in `textStyle`, such as `subheadline`, at `weight`, such as `medium`, one
 * for each of `texts`. SwiftUI sets a line as tall as the tallest font in it, so a narrower width
 * that truncates the text sets a line no taller, and the width does not count.
 */
export function measureSwiftUI(
  textStyle: string,
  weight: string,
  texts: readonly string[],
): TitleMetrics {
  return native().measure(textStyle, weight, [...texts]);
}

/**
 * Lines of Compose text in Material's `typography`, such as `titleSmall`, one for each of
 * `titles`, each kept to one line at its width and ended with an ellipsis where it is cut.
 */
export function measureCompose(typography: string, titles: readonly Title[]): TitleMetrics {
  return native().measure(typography, [...titles]);
}

/** The revision of the text size the measures above take now: see `TitleMetrics`. */
export function textSizeRevision(): number {
  return native().revision();
}

/**
 * Calls `listener` each time the text size changes, once the measures above give the new size and
 * its new revision. The system tells the module itself, so a measure taken as `listener` runs is
 * never of the size before, however React Native's own news of the change is ordered with it.
 */
export function addTextSizeListener(listener: () => void): EventSubscription {
  return native().addListener("onTextSizeChange", listener);
}
