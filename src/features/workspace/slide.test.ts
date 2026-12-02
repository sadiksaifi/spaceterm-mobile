import { describe, expect, it } from "vitest";

import { slideStart, tabSlide, workspaceSlide } from "./slide";

describe("tabSlide", () => {
  const pills = ["a", "b", "c"];

  it("moves the content left for a pill right of the selected one", () => {
    expect(tabSlide(pills, "a", "c")).toBe("left");
    expect(tabSlide(pills, "b", "c")).toBe("left");
  });

  it("moves the content right for a pill left of the selected one", () => {
    expect(tabSlide(pills, "c", "a")).toBe("right");
  });

  it("does not move for the selected pill, a Tab not listed, or no Tab selected", () => {
    expect(tabSlide(pills, "b", "b")).toBeNull();
    expect(tabSlide(pills, "b", "gone")).toBeNull();
    expect(tabSlide(pills, null, "b")).toBeNull();
  });
});

describe("workspaceSlide", () => {
  const rows = ["mac/a", "mac/b", "pi/c"];

  it("moves the content up for a Workspace listed below this one", () => {
    expect(workspaceSlide(rows, "mac/a", "pi/c")).toBe("up");
  });

  it("moves the content down for a Workspace listed above this one", () => {
    expect(workspaceSlide(rows, "pi/c", "mac/b")).toBe("down");
  });

  it("does not move for a Workspace not listed", () => {
    expect(workspaceSlide(rows, "mac/a", "mac/gone")).toBeNull();
  });
});

describe("slideStart", () => {
  const size = { width: 402, height: 700 };

  it("starts the next content a view away, on the side it comes in from", () => {
    expect(slideStart("left", size)).toEqual({ x: 402, y: 0 });
    expect(slideStart("right", size)).toEqual({ x: -402, y: 0 });
    expect(slideStart("up", size)).toEqual({ x: 0, y: 700 });
    expect(slideStart("down", size)).toEqual({ x: 0, y: -700 });
  });
});
