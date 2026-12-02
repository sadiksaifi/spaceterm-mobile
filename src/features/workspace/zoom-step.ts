import type { Pane } from "@/shared/machines/model";

/** What the Pane screens do so the Workspace shows the Pane it wants, or its canvas. */
export type ZoomStep =
  | { kind: "stay" }
  /** A Pane screen comes over the canvas. */
  | { kind: "push"; pane: Pane }
  /** Another Pane screen takes the place of the one on top. */
  | { kind: "replace"; pane: Pane }
  /** The Pane screen on top leaves for the canvas. */
  | { kind: "pop" };

/**
 * The one step from `showing`, the Pane whose screen is on top or `null` for the canvas, to
 * `wanted`. `heading` is where the last step went while it is under way, so no step is taken
 * twice: a Pane that closes takes its screen back to the canvas once.
 */
export function zoomStep(
  showing: string | null,
  wanted: Pane | null,
  heading: string | null | undefined,
): ZoomStep {
  const target = wanted?.id ?? null;
  if (showing === target || heading === target) return { kind: "stay" };
  if (wanted === null) return { kind: "pop" };
  return showing === null ? { kind: "push", pane: wanted } : { kind: "replace", pane: wanted };
}
