import { describe, expect, it } from "vitest";

import type { Pane, Tab, Workspace } from "@/shared/machines/model";

import {
  closePaneStep,
  closeTabStep,
  expectingNone,
  expectingTab,
  NO_GRID_STATE,
  unexpired,
  UNLISTED_TAB_FOR,
} from "./grid";

function pane(id: string, extra: Partial<Pane> = {}): Pane {
  return {
    id,
    name: id,
    source: null,
    side: "right",
    running: false,
    controlledElsewhere: false,
    ...extra,
  };
}

function tab(id: string, panes: Pane[] = [pane(`${id}-p`)]): Tab {
  return { id, name: id, panes };
}

function workspace(tabs: Tab[]): Workspace {
  return {
    id: "w",
    name: "api",
    directory: "~/srv/api",
    terminalSessions: tabs.length,
    tabs,
    repository: null,
    group: null,
  };
}

describe("closing", () => {
  const idle = tab("idle");
  const busy = tab("busy", [pane("x"), pane("y", { running: true })]);
  const held = tab("held", [pane("z", { controlledElsewhere: true })]);
  const listed = workspace([idle, busy, held]);

  it("closes an idle Tab at once and asks when a command runs or another device controls a Pane", () => {
    expect(closeTabStep(listed, idle)).toBe("close");
    expect(closeTabStep(listed, busy)).toBe("ask");
    expect(closeTabStep(listed, held)).toBe("ask");
  });

  it("asks to Kill Workspace for the last Tab", () => {
    expect(closeTabStep(workspace([idle]), idle)).toBe("kill");
  });

  it("asks before closing a Pane that runs a command, and treats a Tab's last Pane as the Tab", () => {
    expect(closePaneStep(listed, busy, busy.panes[0])).toBe("close");
    expect(closePaneStep(listed, busy, busy.panes[1])).toBe("ask");
    expect(closePaneStep(workspace([held]), held, held.panes[0])).toBe("kill");
  });
});

describe("a Tab the Machine answered with and has yet to list", () => {
  const answered = expectingTab(NO_GRID_STATE, "new", 1000);

  it("is expected for a while from the answer", () => {
    expect(answered).toMatchObject({ expecting: "new", until: 1000 + UNLISTED_TAB_FOR });
    expect(unexpired(answered, 1000 + UNLISTED_TAB_FOR - 1)).toBe(answered);
  });

  it("is let go of once that while is past, however long after", () => {
    expect(unexpired(answered, 1000 + UNLISTED_TAB_FOR)).toMatchObject({
      expecting: null,
      until: null,
    });
    expect(unexpired(answered, 1000 + 60 * UNLISTED_TAB_FOR).expecting).toBeNull();
  });

  it("has no time before the Machine's answer, and none once nothing is expected", () => {
    const pending = { ...NO_GRID_STATE, expecting: "" };

    expect(unexpired(pending, Number.MAX_SAFE_INTEGER)).toBe(pending);
    expect(expectingNone(answered)).toMatchObject({ expecting: null, until: null });
    expect(expectingNone(NO_GRID_STATE)).toBe(NO_GRID_STATE);
  });
});
