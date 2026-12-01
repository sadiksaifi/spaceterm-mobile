import { afterEach, describe, expect, it, vi } from "vitest";

import type { Pane, Tab } from "@/shared/machines/model";

import { closeAlertText, sessionText } from "./text";

function pane(id: string, name: string): Pane {
  return { id, name, source: null, side: "right", running: true, controlledElsewhere: false };
}

function tab(panes: Pane[]): Tab {
  return { id: "t", name: panes[0]?.name ?? "", worktree: null, panes };
}

const expo = pane("p-expo", "expo start");
const log = pane("p-log", "git log");

describe("sessionText", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("says where a Terminal Session with no screen is, and nothing for a live one", () => {
    expect(sessionText("not-started")).toBe("Terminal Session not started");
    expect(sessionText("ended")).toBe("Terminal Session ended");
    expect(sessionText("live")).toBeNull();
  });

  it("uses title case on iOS", () => {
    vi.stubEnv("EXPO_OS", "ios");
    expect(sessionText("not-started")).toBe("Terminal Session Not Started");
    expect(sessionText("ended")).toBe("Terminal Session Ended");
  });
});

// Vitest runs without EXPO_OS, so these are the sentence-case words Android shows.
describe("closeAlertText", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names the Tab and counts its Terminal Sessions", () => {
    expect(closeAlertText({ kind: "close-tab", tab: tab([expo, log]) })).toEqual({
      title: "Close expo start?",
      body: "This ends its 2 Terminal Sessions.",
      action: "Close Tab",
    });
  });

  it("names a Tab of one Pane", () => {
    expect(closeAlertText({ kind: "close-tab", tab: tab([log]) })).toEqual({
      title: "Close git log?",
      body: "This ends its Terminal Session.",
      action: "Close Tab",
    });
  });

  it("names the Pane", () => {
    expect(closeAlertText({ kind: "close-pane", tab: tab([expo, log]), pane: log })).toEqual({
      title: "Close git log?",
      body: "This ends its Terminal Session.",
      action: "Close Pane",
    });
  });

  it("quotes the name on iOS, as Kill Workspace does", () => {
    vi.stubEnv("EXPO_OS", "ios");
    expect(closeAlertText({ kind: "close-tab", tab: tab([expo]) }).title).toBe(
      "Close “expo start”?",
    );
    expect(closeAlertText({ kind: "close-pane", tab: tab([expo, log]), pane: log }).title).toBe(
      "Close “git log”?",
    );
  });
});
