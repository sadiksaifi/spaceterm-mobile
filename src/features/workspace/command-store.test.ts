import { describe, expect, it } from "vitest";

import type { MachinesSnapshot, Pane, Tab, Workspace } from "@/shared/machines/model";

import {
  answerCommand,
  changeCommands,
  NO_COMMANDS,
  pruneCommands,
  readCommands,
  toggled,
} from "./command-store";

function pane(id: string): Pane {
  return { id, name: id, source: null, side: "right", running: false, controlledElsewhere: false };
}

const tab = (id: string, ...panes: string[]): Tab => ({
  id,
  name: id,
  worktree: null,
  panes: panes.map(pane),
});

function workspace(id: string, tabs: Tab[]): Workspace {
  return { id, name: id, directory: `~/${id}`, terminalSessions: 1, tabs, repository: null };
}

/** A snapshot of Machine `id`, connected and listing `workspaces`, or in `connection`. */
function snapshot(id: string, workspaces: Workspace[], connection = "connected"): MachinesSnapshot {
  const machine = { id, name: id, connection, workspaces };
  return { starting: false, machines: [machine as MachinesSnapshot["machines"][number]] };
}

/** Each test gets its own Machine, so the commands the store keeps do not carry over. */
let machines = 0;
const machine = () => `mac-${(machines += 1)}`;

/** Sends command `id` in Workspace `w` of `mac`, with a close of `closing` if given. */
function send(mac: string, id: string, closing?: string) {
  changeCommands(mac, "w", (state) => ({
    ...state,
    underway: toggled(state.underway, id, true),
    closing: closing === undefined ? state.closing : toggled(state.closing, closing, true),
  }));
}

describe("the commands kept for a Workspace", () => {
  it("let go of a close once the Machine stops listing what it closed", () => {
    const mac = machine();
    send(mac, "close-pane/a2", "a2");
    answerCommand(mac, "w", "close-pane/a2", null, null);
    expect(readCommands(mac, "w").closing.has("a2")).toBe(true);

    pruneCommands(snapshot(mac, [workspace("w", [tab("t", "a1")])]), 0);
    // Nothing is left, so the Workspace holds nothing.
    expect(readCommands(mac, "w")).toBe(NO_COMMANDS);
  });

  it("let go of a refusal with nothing left to try again, or past its time", () => {
    const mac = machine();
    const listed = [workspace("w", [tab("t", "a1", "a2")])];
    const split = { command: "new-pane", tab: tab("t", "a1", "a2"), source: pane("a2") } as const;
    send(mac, "new-pane/t");
    answerCommand(mac, "w", "new-pane/t", { ...split, side: "right" }, 100);

    pruneCommands(snapshot(mac, listed), 99);
    expect(readCommands(mac, "w").failure).not.toBeNull();
    pruneCommands(snapshot(mac, listed), 100);
    expect(readCommands(mac, "w")).toBe(NO_COMMANDS);

    send(mac, "new-pane/t");
    answerCommand(mac, "w", "new-pane/t", { ...split, side: "right" }, null);
    pruneCommands(snapshot(mac, [workspace("w", [tab("t", "a1")])]), 0);
    expect(readCommands(mac, "w")).toBe(NO_COMMANDS);
  });

  it("let go of a Workspace the Machine stops listing, which takes no late answer", () => {
    const mac = machine();
    send(mac, "new-tab");
    pruneCommands(snapshot(mac, []), 0);
    expect(readCommands(mac, "w")).toBe(NO_COMMANDS);

    answerCommand(mac, "w", "new-tab", { command: "new-tab", worktree: null }, null);
    expect(readCommands(mac, "w")).toBe(NO_COMMANDS);
  });

  it("let go of a Machine no longer paired", () => {
    const mac = machine();
    send(mac, "new-tab");
    pruneCommands({ starting: false, machines: [] }, 0);
    expect(readCommands(mac, "w")).toBe(NO_COMMANDS);
  });

  it("keep everything while the Machine is not connected", () => {
    const mac = machine();
    send(mac, "new-tab");
    pruneCommands(snapshot(mac, [], "reconnecting"), 0);
    expect(readCommands(mac, "w").underway.has("new-tab")).toBe(true);
  });
});
