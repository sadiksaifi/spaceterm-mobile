import { describe, expect, it } from "vitest";

import type { Machine, Pane, Tab } from "@/shared/machines/model";

import {
  followedView,
  NO_SAVED_VIEW,
  settledView,
  shownView,
  stillListed,
  zoomed,
} from "./saved-view";

const pane = (id: string): Pane => ({
  id,
  name: id,
  source: null,
  side: "right",
  running: false,
});
const tab = (id: string, ...panes: string[]): Tab => ({
  id,
  name: id,
  panes: panes.map(pane),
});

const one = tab("t1", "p1");
const split = tab("t2", "p2", "p3");
const other = tab("t3", "p4", "p5");
const tabs = [one, split, other];

describe("shownView", () => {
  it("shows the first Tab when nothing was saved", () => {
    expect(shownView(NO_SAVED_VIEW, tabs)).toEqual({ tab: one, pane: null });
  });

  it("shows the saved Tab zoomed into its saved Pane", () => {
    const saved = { tab: "t2", zoom: { t2: "p3" } };

    expect(shownView(saved, tabs)).toEqual({ tab: split, pane: split.panes[1] });
  });

  it("falls back to the first Tab when the saved Tab has gone", () => {
    expect(shownView({ tab: "gone", zoom: {} }, tabs).tab).toBe(one);
  });

  it("falls back to the first Tab, not the Tab used before the saved one", () => {
    // t3 was selected after t2, then closed on the computer.
    expect(shownView({ tab: "t3", zoom: {} }, [one, split]).tab).toBe(one);
  });

  it("shows the Tab's canvas when its saved Pane has gone", () => {
    expect(shownView({ tab: "t2", zoom: { t2: "gone" } }, tabs)).toEqual({
      tab: split,
      pane: null,
    });
  });

  it("shows a Tab left with one Pane on its own, not zoomed in", () => {
    expect(shownView({ tab: "t1", zoom: { t1: "p1" } }, tabs)).toEqual({ tab: one, pane: null });
  });

  it("shows nothing for a Workspace with no Tab shown", () => {
    expect(shownView({ tab: "t1", zoom: {} }, [])).toEqual({ tab: null, pane: null });
  });
});

describe("settledView", () => {
  it("keeps what was saved when it still exists and shows", () => {
    const saved = { tab: "t2", zoom: { t2: "p3", t3: "p5" } };

    expect(settledView(saved, shownView(saved, tabs), tabs)).toBe(saved);
  });

  it("clears a gone Tab and the zooms of gone Tabs and Panes", () => {
    const saved = { tab: "gone", zoom: { gone: "p9", t2: "gone", t3: "p5" } };

    expect(settledView(saved, shownView(saved, tabs), tabs)).toEqual({
      tab: "t1",
      zoom: { t3: "p5" },
    });
  });

  it("forgets the zoom of a Tab left with one Pane, so a later split shows its canvas", () => {
    const saved = { tab: "t1", zoom: { t2: "p3" } };
    const shrunk = tab("t2", "p3");

    const settled = settledView(saved, shownView(saved, [one, shrunk]), [one, shrunk]);
    expect(settled).toEqual({ tab: "t1", zoom: {} });

    const splitAgain = tab("t2", "p3", "p9");
    expect(shownView({ ...settled, tab: "t2" }, [one, splitAgain])).toEqual({
      tab: splitAgain,
      pane: null,
    });
  });

  it("saves the Tab shown in place of one of another Worktree", () => {
    const saved = { tab: "t3", zoom: {} };

    expect(settledView(saved, shownView(saved, [one, split]), tabs)).toEqual({
      tab: "t1",
      zoom: {},
    });
  });
});

describe("followedView", () => {
  const four = tab("t4", "p6");

  it("shows the Tab after a closed Tab", () => {
    const saved = { tab: "t2", zoom: {} };

    expect(followedView(saved, tabs, [one, other]).tab).toBe("t3");
  });

  it("shows the Tab before a closed last Tab", () => {
    const saved = { tab: "t3", zoom: {} };

    expect(followedView(saved, tabs, [one, split]).tab).toBe("t2");
  });

  it("skips the Tabs that closed with it", () => {
    const saved = { tab: "t2", zoom: {} };

    expect(followedView(saved, [one, split, other, four], [one, four]).tab).toBe("t4");
    expect(followedView(saved, [one, split, other], [one]).tab).toBe("t1");
  });

  it("zooms into the Pane after a closed zoomed Pane, else the one before it", () => {
    const wide = tab("t2", "p2", "p3", "p7");

    expect(
      followedView({ tab: "t2", zoom: { t2: "p3" } }, [one, wide], [one, tab("t2", "p2", "p7")])
        .zoom,
    ).toEqual({ t2: "p7" });
    expect(
      followedView({ tab: "t2", zoom: { t2: "p7" } }, [one, wide], [one, tab("t2", "p2", "p3")])
        .zoom,
    ).toEqual({ t2: "p3" });
  });

  it("leaves the zooms of the Tabs not shown to be cleared", () => {
    const saved = { tab: "t1", zoom: { t2: "p3" } };

    expect(followedView(saved, tabs, [one, tab("t2", "p2", "p7"), other])).toBe(saved);
  });

  it("returns the view itself when what it shows is still listed", () => {
    const saved = { tab: "t2", zoom: { t2: "p3" } };

    expect(followedView(saved, tabs, [split])).toBe(saved);
  });

  it("leaves a Tab it never saw listed to the first Tab", () => {
    const saved = { tab: "gone", zoom: {} };

    expect(followedView(saved, tabs, [split, other])).toBe(saved);
  });
});

describe("zoomed", () => {
  it("zooms a Tab in and back out", () => {
    const zoomedIn = zoomed(NO_SAVED_VIEW, "t2", "p3");

    expect(zoomedIn).toEqual({ tab: null, zoom: { t2: "p3" } });
    expect(zoomed(zoomedIn, "t2", null)).toEqual({ tab: null, zoom: {} });
  });

  it("returns the view itself when nothing changes", () => {
    expect(zoomed(NO_SAVED_VIEW, "t2", null)).toBe(NO_SAVED_VIEW);
  });
});

describe("stillListed", () => {
  const machine = (connection: Machine["connection"], workspaces: string[]): Machine =>
    ({
      id: "m",
      name: "m",
      connection,
      workspaces: workspaces.map((id) => ({
        id,
        name: id,
        directory: "~",
        terminalSessions: 0,
        tabs: [],
        worktree: null,
        group: null,
        missing: null,
      })),
    }) as Machine;

  it("forgets a Workspace its connected Machine no longer lists, as after Kill Workspace", () => {
    const snapshot = { machines: [machine("connected", ["w1"])], starting: false };

    expect(stillListed(snapshot, "m", "w1")).toBe(true);
    expect(stillListed(snapshot, "m", "w2")).toBe(false);
  });

  it("keeps the Workspaces of a Machine that is not connected, and forgets an unpaired one's", () => {
    const snapshot = { machines: [machine("not-connected", [])], starting: false };

    expect(stillListed(snapshot, "m", "w1")).toBe(true);
    expect(stillListed(snapshot, "gone", "w1")).toBe(false);
  });
});
