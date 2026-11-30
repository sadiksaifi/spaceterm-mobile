/** Which way the content moves: what shows leaves that way, and what comes next follows it in. */
export type SlideDirection = "left" | "right" | "up" | "down";

/**
 * A Tab switch moves the content away from the pill tapped: left for a pill right of the selected
 * one, right for one left of it. `order` is the pills' Tab ids, left to right.
 */
export function tabSlide(
  order: readonly string[],
  from: string | null,
  to: string,
): "left" | "right" | null {
  const was = from === null ? -1 : order.indexOf(from);
  const next = order.indexOf(to);
  if (was === -1 || next === -1 || was === next) return null;
  return next > was ? "left" : "right";
}

/**
 * A Workspace switch from the Workspaces sheet moves the content up for a Workspace listed below
 * this one, and down for one listed above. `order` is the sheet's rows, top to bottom.
 */
export function workspaceSlide(
  order: readonly string[],
  from: string,
  to: string,
): "up" | "down" | null {
  const was = order.indexOf(from);
  const next = order.indexOf(to);
  if (was === -1 || next === -1 || was === next) return null;
  return next > was ? "up" : "down";
}

/**
 * How far the next content starts from its place, in a view of `size`: one view's width or height
 * away, on the side it comes in from. What showed ends as far away on the other side.
 */
export function slideStart(
  direction: SlideDirection,
  size: { width: number; height: number },
): { x: number; y: number } {
  switch (direction) {
    case "left":
      return { x: size.width, y: 0 };
    case "right":
      return { x: -size.width, y: 0 };
    case "up":
      return { x: 0, y: size.height };
    case "down":
      return { x: 0, y: -size.height };
  }
}
