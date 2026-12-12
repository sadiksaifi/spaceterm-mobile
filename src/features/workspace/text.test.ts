import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionEnded } from "@/modules/libspaceterm";
import { noScreen, type Pane, type PaneScreen, type Tab } from "@/shared/machines/model";

import { closeAlertText, coverText, sessionText, spokenSession } from "./text";

function pane(id: string, name: string): Pane {
  return { id, name, source: null, side: "right", running: true };
}

function tab(panes: Pane[]): Tab {
  return { id: "t", name: panes[0]?.name ?? "", panes };
}

const expo = pane("p-expo", "expo start");
const log = pane("p-log", "git log");

describe("sessionText", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("says where a Terminal Session with no screen is, and nothing for a live one", () => {
    expect(sessionText({ session: "not-started" })).toEqual(["Terminal Session not started"]);
    expect(sessionText({ session: "ended" })).toEqual(["Terminal Session ended"]);
    expect(sessionText({ session: "live" })).toBeNull();
  });

  it("says what ended a Terminal Session where the Machine says, as the Pane's page does", () => {
    const ended = (cause: SessionEnded) => {
      const page = coverText({ kind: "ended", cause, starting: false }, null);
      expect(sessionText({ session: "ended", cause })).toEqual([page.title, page.body]);
      return sessionText({ session: "ended", cause })?.[1];
    };
    expect(ended({ kind: "exited", code: 1 })).toBe("The shell exited with code 1.");
    expect(ended({ kind: "signaled" })).toBe("A signal ended the shell.");
    expect(ended({ kind: "end-all-sessions" })).toBe(
      "End All Sessions ended this Pane’s Terminal Session and cleared its output.",
    );
  });

  it("uses title case on iOS", () => {
    vi.stubEnv("EXPO_OS", "ios");
    expect(sessionText({ session: "not-started" })).toEqual(["Terminal Session Not Started"]);
    expect(sessionText({ session: "ended" })).toEqual(["Terminal Session Ended"]);
    expect(sessionText({ session: "ended", cause: { kind: "exited", code: 1 } })).toEqual([
      "Terminal Session Ended",
      "The shell exited with code 1.",
    ]);
  });
});

describe("spokenSession", () => {
  it("says what a tile shows in place of a screen, its cause included", () => {
    expect(spokenSession(noScreen("ended", { kind: "exited", code: 1 }))).toBe(
      "Terminal Session ended. The shell exited with code 1.",
    );
    expect(spokenSession(noScreen("ended"))).toBe("Terminal Session ended");
    expect(spokenSession(noScreen("not-started"))).toBe("Terminal Session not started");
  });

  it("says nothing of a tile that shows a screen, or none yet", () => {
    const colors = {} as NonNullable<PaneScreen["colors"]>;
    expect(spokenSession({ ...noScreen("ended"), session: "live", colors })).toBeUndefined();
    expect(spokenSession(undefined)).toBeUndefined();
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
