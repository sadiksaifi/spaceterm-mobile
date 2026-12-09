import { describe, expect, it, vi } from "vitest";

import type { Pane, Tab, Workspace } from "@/shared/machines/model";

import { headerInset, headerText, moreMenu } from "./frame-model";
import type { WorkspaceSession } from "./session";

const pane = (id: string): Pane => ({
  id,
  name: id,
  source: null,
  side: "right",
  running: false,
});
const tab = (...panes: string[]): Tab => ({
  id: "t",
  name: "t",
  panes: panes.map(pane),
});

const workspace: Workspace = {
  id: "w",
  name: "api",
  directory: "~/api",
  terminalSessions: 2,
  tabs: [],
  worktree: null,
  group: null,
  missing: null,
};
const machine = { id: "mac", name: "Mac" };
const connected: WorkspaceSession["view"] = { kind: "tabs", machine, workspace };

function session(
  shown: Tab | null,
  zoomed: Pane | null = null,
  view: WorkspaceSession["view"] = connected,
) {
  const commands = {
    closing: vi.fn(() => false),
    closePane: vi.fn(),
    closeTab: vi.fn(),
  } as unknown as WorkspaceSession["commands"];
  return {
    view,
    tab: shown,
    only: shown?.panes.length === 1 ? shown.panes[0] : null,
    zoomed,
    named: zoomed,
    picking: null,
    commands,
    canSplit: vi.fn(() => view.kind === "tabs"),
    split: vi.fn(),
    pickSplit: vi.fn(),
  } satisfies Partial<WorkspaceSession>;
}

describe("headerText", () => {
  it("names the Workspace over its Machine on the canvas", () => {
    expect(headerText(session(tab("a", "b")))).toEqual({ title: "api", subtitle: "Mac" });
  });

  it("adds the Machine's state while it is not connected", () => {
    const view = { kind: "unreachable", machine, workspace, state: "not-connected" } as const;

    expect(headerText(session(null, null, view)).subtitle).toBe("Mac · Not connected");
  });

  it("names the Machine over its state for a Workspace it has yet to list", () => {
    const unnamed = { ...workspace, name: "" };
    const view = {
      kind: "unreachable",
      machine,
      workspace: unnamed,
      state: "reconnecting",
    } as const;

    expect(headerText(session(null, null, view))).toEqual({
      title: "Mac",
      subtitle: "Reconnecting…",
    });
  });

  it("names the Pane over its Workspace on a Pane screen", () => {
    const shown = tab("a", "b");

    expect(headerText(session(shown, shown.panes[1]))).toEqual({ title: "b", subtitle: "api" });
  });

  it("names the split and what to do while it waits for a Pane", () => {
    expect(headerText({ ...session(tab("a", "b")), picking: "down" })).toEqual({
      title: "Split down",
      subtitle: "Tap the Pane to split",
    });
  });
});

describe("headerInset", () => {
  it("counts the header as measured last until the frame's own safe area is known", () => {
    expect(headerInset(62, 62, 54)).toEqual({ inset: 116, bar: null });
    expect(headerInset(62, 0, 54)).toEqual({ inset: 116, bar: null });
  });

  it("takes the frame's own safe area once it has the header in it, and the bar's height", () => {
    expect(headerInset(62, 106, 54)).toEqual({ inset: 106, bar: 44 });
  });
});

describe("moreMenu", () => {
  it("asks for the Pane to split on a canvas of several", () => {
    const shown = session(tab("a", "b"));
    moreMenu(shown).splitRight.onPress?.();

    expect(shown.pickSplit).toHaveBeenCalledWith("right");
    expect(moreMenu(shown).closePane).toBeNull();
  });

  it("splits a Tab's only Pane at once", () => {
    const shown = session(tab("a"));
    moreMenu(shown).splitDown.onPress?.();

    expect(shown.split).toHaveBeenCalledWith(shown.tab!.panes[0], "down");
  });

  it("splits and closes the Pane on screen", () => {
    const listed = tab("a", "b");
    const shown = session(listed, listed.panes[1]);
    const menu = moreMenu(shown);
    menu.splitRight.onPress?.();
    menu.closePane?.onPress?.();

    expect(shown.split).toHaveBeenCalledWith(listed.panes[1], "right");
    expect(shown.commands.closePane).toHaveBeenCalledWith(listed, listed.panes[1]);
  });

  it("offers no split of a Pane that cannot be split, on its screen or as a Tab's only Pane", () => {
    const listed = tab("a", "b");
    for (const shown of [session(listed, listed.panes[1]), session(tab("a"))]) {
      shown.canSplit.mockReturnValue(false);
      const menu = moreMenu(shown);

      expect([menu.splitRight.onPress, menu.splitDown.onPress]).toEqual([undefined, undefined]);
      expect(menu.closeTab.onPress).toBeDefined();
    }
  });

  it("pastes and finds in the live terminal on the page while its Terminal Session is live", () => {
    const controls = (live: boolean, pasteable: boolean) => ({
      live,
      pasteable,
      paste: vi.fn(),
      find: vi.fn(),
      finding: null,
      cancelUpload: null,
    });
    const shown = session(tab("a"));
    const ready = controls(true, true);
    const menu = moreMenu(shown, ready);
    menu.paste?.onPress?.();
    menu.find?.onPress?.();

    expect([ready.paste, ready.find].map((each) => each.mock.calls.length)).toEqual([1, 1]);
    // Nothing to paste leaves Find; a terminal that is not live takes neither.
    expect(moreMenu(shown, controls(true, false)).paste?.onPress).toBeUndefined();
    expect(moreMenu(shown, controls(true, false)).find?.onPress).toBeDefined();
    const idle = moreMenu(shown, controls(false, true));
    expect([idle.paste?.onPress, idle.find?.onPress]).toEqual([undefined, undefined]);
    // Without a live terminal on the page, the menu has neither.
    expect([moreMenu(shown).paste, moreMenu(shown).find]).toEqual([null, null]);
  });

  it("offers nothing while the Machine is not connected", () => {
    const view = { kind: "unreachable", machine, workspace, state: "reconnecting" } as const;
    const menu = moreMenu(session(tab("a", "b"), null, view));

    expect([menu.splitRight, menu.splitDown, menu.closeTab].map((each) => each.onPress)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});
