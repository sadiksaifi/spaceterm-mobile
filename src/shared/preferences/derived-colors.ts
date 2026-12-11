import type { AnsiColors, TerminalColors } from "./model";

/** `color` moved `amount` of the way to `toward`, each `#rrggbb` channel on its own, as Desktop mixes. */
export function mix(color: string, toward: string, amount: number): string {
  const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);
  return `#${[1, 3, 5]
    .map((at) => {
      return Math.round(channel(color, at) * (1 - amount) + channel(toward, at) * amount)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/**
 * The faint and bold colors Desktop gives a theme that leaves them out: its own colors moved
 * toward its background, so they keep the theme's hues.
 */
export function derivedColors({
  background,
  foreground,
  normal,
}: Pick<TerminalColors, "background" | "foreground" | "normal">) {
  return {
    dim: normal.map((color) => mix(color, background, 0.35)) as unknown as AnsiColors,
    dimForeground: mix(foreground, background, 0.4),
    brightForeground: foreground,
  };
}
