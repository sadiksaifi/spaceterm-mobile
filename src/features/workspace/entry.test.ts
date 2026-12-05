import { afterEach, describe, expect, it, vi } from "vitest";

import type { MachinesSnapshot, Pane, Tab, Workspace } from "@/shared/machines/model";

import {
  askSwitch,
  askedSwitch,
  dropSwitch,
  restoredPane,
  takeAction,
  workspaceHref,
} from "./entry";

describe("workspaceHref", () => {
  it("links the Workspace's canvas", () => {
    expect(workspaceHref("mac", "w1")).toEqual({
      pathname: "/workspace/[machineId]/[workspaceId]",
      params: { machineId: "mac", workspaceId: "w1" },
    });
  });

  it("runs an asked action once, and none it was not asked for", () => {
    workspaceHref("mac", "w1", { action: "new-tab" });

    expect(takeAction("mac/w1")).toBe("new-tab");
    expect(takeAction("mac/w1")).toBeNull();
  });

  it("drops an earlier action when the Workspace opens without one", () => {
    workspaceHref("mac", "w1", { action: "new-tab" });
    workspaceHref("mac", "w1");

    expect(takeAction("mac/w1")).toBeNull();
  });
});

describe("the Workspace's link, as it was left", () => {
  it("opens the zoomed Pane's screen over the canvas", () => {
    expect(workspaceHref("mac", "w1", { pane: "p2" })).toEqual({
      pathname: "/workspace/[machineId]/[workspaceId]/pane/[paneId]",
      params: { machineId: "mac", workspaceId: "w1", paneId: "p2", enter: "none" },
    });
  });

  it("opens the canvas for an action, which changes what shows", () => {
    expect(workspaceHref("mac", "w1", { pane: "p2", action: "new-tab" })).toEqual({
      pathname: "/workspace/[machineId]/[workspaceId]",
      params: { machineId: "mac", workspaceId: "w1" },
    });
    takeAction("mac/w1");
  });
});

describe("restoredPane", () => {
  const pane = (id: string): Pane => ({
    id,
    name: id,
    source: null,
    side: "right",
    running: false,
    controlledElsewhere: false,
  });
  const tab = (id: string, ...panes: string[]): Tab => ({ id, name: id, panes: panes.map(pane) });
  const listing = (tabs: Tab[]): MachinesSnapshot => {
    const workspace: Workspace = {
      id: "w",
      name: "w",
      directory: "~/w",
      terminalSessions: tabs.length,
      tabs,
      repository: null,
      group: null,
    };
    const machine = { id: "mac", name: "mac", connection: "connected", workspaces: [workspace] };
    return { starting: false, machines: [machine as MachinesSnapshot["machines"][number]] };
  };

  it("is the saved Tab's zoomed Pane while that Tab lists it beside another", () => {
    const listed = listing([tab("t1", "a", "b"), tab("t2", "c", "d")]);
    expect(restoredPane(listed, "mac", "w", { tab: "t2", zoom: { t2: "d" } })).toBe("d");
  });

  it("falls back as the Workspace does: a gone Tab to the first, a gone Pane to the canvas", () => {
    const listed = listing([tab("t1", "a", "b")]);
    expect(restoredPane(listed, "mac", "w", { tab: "gone", zoom: { t1: "b" } })).toBe("b");
    expect(restoredPane(listed, "mac", "w", { tab: "t1", zoom: { t1: "gone" } })).toBeNull();
  });

  it("opens the canvas of a Tab left with one Pane, or a Workspace not listed", () => {
    expect(
      restoredPane(listing([tab("t1", "a")]), "mac", "w", { tab: "t1", zoom: { t1: "a" } }),
    ).toBeNull();
    expect(restoredPane(listing([]), "mac", "other", { tab: "t1", zoom: { t1: "a" } })).toBeNull();
  });
});

describe("a switch asked of a Workspace", () => {
  afterEach(() => {
    vi.useRealTimers();
    dropSwitch("mac/w1");
  });

  it("names the Workspace to switch to until it is dropped", () => {
    askSwitch("mac/w1", "w2");

    expect(askedSwitch("mac/w1")).toBe("w2");
    expect(askedSwitch("mac/w1")).toBe("w2");
    expect(askedSwitch("mac/other")).toBeNull();
    dropSwitch("mac/w1");
    expect(askedSwitch("mac/w1")).toBeNull();
  });

  it("lapses when the Machine has not listed the Workspace in time", () => {
    vi.useFakeTimers();
    askSwitch("mac/w1", "w2");

    vi.advanceTimersByTime(9_999);
    expect(askedSwitch("mac/w1")).toBe("w2");
    vi.advanceTimersByTime(1);
    expect(askedSwitch("mac/w1")).toBeNull();
  });

  it("keeps only the latest switch asked of a Workspace", () => {
    askSwitch("mac/w1", "w2");
    askSwitch("mac/w1", "w3");

    expect(askedSwitch("mac/w1")).toBe("w3");
  });
});
