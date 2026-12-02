/** How long a tile's tap stands for its Pane's screen while the stack has yet to take it. */
export const OPEN_FOR = 1000;

/**
 * Says whether a tap on a tile opens its Pane's screen. Only one Pane screen stands above the
 * canvas, and a push reaches the stack some time after its tap: a second tap meanwhile, on this
 * tile or another, would push a second screen, which one Zoom Out would then leave on top. A tap
 * opens a screen only while the canvas is the `focused` route, and only if the stack's `state`
 * has changed since the last tap that opened one, or that tap is `OPEN_FOR` old.
 */
export function paneOpener(now: () => number = Date.now) {
  let last: { state: unknown; at: number } | null = null;
  return (focused: boolean, state: unknown): boolean => {
    if (!focused) return false;
    if (last !== null && last.state === state && now() - last.at < OPEN_FOR) return false;
    last = { state, at: now() };
    return true;
  };
}
