import { describe, expect, it } from "vitest";

import type { Pane, Tab } from "@/shared/machines/model";

import { shownView, type SavedView } from "./saved-view";
import { zoomStep } from "./zoom-step";

const pane = (id: string): Pane => ({
  id,
  name: id,
  source: null,
  side: "right",
  running: false,
  controlledElsewhere: false,
});
const tab = (id: string, ...panes: string[]): Tab => ({
  id,
  name: id,
  worktree: null,
  panes: panes.map(pane),
});

/** The steps the Workspace takes as it follows `tabs`, the shown Pane's screen on top. */
function stepsAfterClose(saved: SavedView, tabs: Tab[], showing: string) {
  const wanted = shownView(saved, tabs).pane;
  const first = zoomStep(showing, wanted, undefined);
  // The step is under way: the Pane screen has not left yet, and the Workspace renders again.
  const heading = first.kind === "pop" ? null : undefined;
  return [first, zoomStep(showing, wanted, heading)];
}

describe("zoomStep", () => {
  it("leaves once for the canvas when the zoomed Pane of a Tab of two closes", () => {
    const saved = { tab: "t", zoom: { t: "p2" } };

    expect(stepsAfterClose(saved, [tab("t", "p1")], "p2")).toEqual([
      { kind: "pop" },
      { kind: "stay" },
    ]);
  });

  it("leaves once for the canvas when the zoomed Pane of a Tab of three closes", () => {
    const saved = { tab: "t", zoom: { t: "p3" } };

    expect(stepsAfterClose(saved, [tab("t", "p1", "p2")], "p3")).toEqual([
      { kind: "pop" },
      { kind: "stay" },
    ]);
  });

  it("stays while the screen shows what is wanted", () => {
    expect(zoomStep("p2", pane("p2"), undefined)).toEqual({ kind: "stay" });
    expect(zoomStep(null, null, undefined)).toEqual({ kind: "stay" });
  });

  it("comes over the canvas, or takes the place of another Pane screen", () => {
    expect(zoomStep(null, pane("p2"), undefined)).toEqual({ kind: "push", pane: pane("p2") });
    expect(zoomStep("p1", pane("p2"), undefined)).toEqual({ kind: "replace", pane: pane("p2") });
    expect(zoomStep("p1", pane("p2"), "p2")).toEqual({ kind: "stay" });
  });
});
