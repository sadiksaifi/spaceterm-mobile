import type { SessionEnded } from "@/modules/terminal";
import type { PaneProgress, PaneScreen } from "@/shared/machines/model";
import { cased } from "@/shared/text";

import type { TerminalCover } from "./terminal-state";
import type { TabAlert, TabFailure } from "./use-tab-commands";

export const text = {
  back: "Back",
  more: cased("More", "More options"),
  renameWorkspace: "Rename Workspace",
  killWorkspace: "Kill Workspace",
  newTab: "New Tab",
  closeTab: "Close Tab",
  closePane: "Close Pane",
  splitRight: cased("Split Right", "Split right"),
  splitDown: cased("Split Down", "Split down"),
  /** The subtitle while Split Right or Split Down waits for a Pane. */
  tapPaneToSplit: "Tap the Pane to split",
  cancelSplit: cased("Cancel Split", "Cancel split"),
  zoomOut: cased("Zoom Out", "Zoom out"),
  showKeyboard: "Show keyboard",
  /** What VoiceOver and TalkBack say of the terminal's line with the cursor on it. */
  cursor: "Cursor",
  /** What TalkBack calls a Pane's terminal. */
  terminal: "Terminal",
  paste: "Paste",
  find: "Find",
  /** Terminal Find's field and buttons, in the top app bar on Android, as iOS's bar names them. */
  closeFind: cased("Close Find", "Close find"),
  findPrevious: cased("Find Previous", "Find previous"),
  findNext: cased("Find Next", "Find next"),
  /**
   * What Terminal Find found: the current match's place among them once a step selected one, as
   * iOS and Desktop say it.
   */
  findResults: (matches: number, current: number | undefined) =>
    matches === 0
      ? "No matches"
      : current !== undefined
        ? `${current} of ${matches}`
        : matches === 1
          ? "1 match"
          : `${matches} matches`,
  /** What VoiceOver says of the work a Tab's program reports, in SpaceTerm Desktop's words. */
  progress: (progress: PaneProgress) =>
    progress.kind === "indeterminate"
      ? "In progress"
      : `${{ busy: "Busy", error: "Error", paused: "Paused" }[progress.kind]}, ${progress.percent}%`,
  /** Before a paste that could run commands goes to the terminal. */
  pasteAlert: {
    title: cased("Paste Text?", "Paste text?"),
    lines: "Pasting multiple lines may run commands.",
    risky: "Pasting this text can change how the terminal behaves or run commands.",
    confirm: "Paste",
    cancel: "Cancel",
  },
  /** A paste larger than the Machine takes at once, which sends nothing. */
  pasteTooLargeAlert: {
    title: cased("Can’t Paste Text", "Can’t paste text"),
    message: "Paste up to {limit} at a time.",
    ok: "OK",
  },
  /**
   * Attaching files from the key row, and the upload that sends them to the Machine before their
   * paths paste. `{size}` stands for every picked file's size. Each failure says why, as far as
   * the person can act on it.
   */
  upload: {
    attach: "Attach",
    chooseFiles: cased("Choose Files", "Choose files"),
    photoLibrary: cased("Photo Library", "Photo library"),
    preparing: "Preparing",
    uploading: "Uploading {size}",
    cancel: cased("Cancel Upload", "Cancel upload"),
    tryAgain: cased("Try Again", "Try again"),
    dismiss: "Dismiss",
    insufficientSpace: "Not enough storage.",
    notPermitted: "Permission denied.",
    inUse: "Uploading from another device.",
    damaged: "Files arrived damaged.",
    unreadable: "Couldn’t read the files.",
    connectionLost: "Connection lost.",
    unsupported: "Update SpaceTerm to send files.",
    failed: "Upload failed.",
  },
  /** A copy too large for the clipboard, which copies nothing. Android only: iOS takes any. */
  copyTooLargeAlert: {
    title: cased("Can’t Copy Text", "Can’t copy text"),
    message: "The selection is too large for the clipboard.",
    ok: "OK",
  },
  /**
   * A copy that could not read every selected line, as the Machine no longer keeps some or the
   * connection ended first, which copies nothing. Selecting again copies what can be read now.
   */
  copyFailedAlert: {
    title: cased("Can’t Copy Text", "Can’t copy text"),
    message: "SpaceTerm couldn’t read all of the selected text. Select the text again to copy it.",
    ok: "OK",
  },
  /** Once programs' reads of the clipboard are refused, as the system asks before each one. */
  clipboardReadAlert: {
    title: cased("Clipboard Not Shared", "Clipboard not shared"),
    message:
      "A program asked to read the clipboard. To let programs read it, set Paste from Other Apps to Allow in SpaceTerm’s settings.",
    settings: "Settings",
    ok: "OK",
  },
  workspaces: "Workspaces",
  newWorkspace: "New Workspace",
  cancelSearch: cased("Cancel Search", "Cancel search"),
  searchWorkspaces: "Search Workspaces",
  clearText: "Clear text",
  cancel: "Cancel",
  tryAgain: cased("Try Again", "Try again"),
  /** What screen readers say for the checked Workspace in the sheet. */
  current: "Current",
};

/**
 * What a Pane with no screen says in its place, a line each: where its Terminal Session is, and
 * what ended an ended one where the Machine says, in the words of the Pane's page. A Session that
 * is live has its own screen, empty or not.
 */
export function sessionText({
  session,
  cause,
}: Pick<PaneScreen, "session" | "cause">): string[] | null {
  switch (session) {
    case "not-started":
      return [cased("Terminal Session Not Started", "Terminal Session not started")];
    case "ended": {
      const ended = cased("Terminal Session Ended", "Terminal Session ended");
      return cause === undefined ? [ended] : [ended, causeText(cause)];
    }
    case "live":
      return null;
  }
}

/**
 * What a screen reader says of a Pane's tile after its name, whose snapshot it skips: the
 * `sessionText` the tile shows, if any.
 */
export function spokenSession(screen: PaneScreen | undefined): string | undefined {
  return screen?.colors === null ? sessionText(screen)?.join(". ") : undefined;
}

/**
 * What a Pane's page says in place of its terminal, and its action: why the Pane has no shell, or
 * that its terminal is connecting.
 */
export function coverText(cover: TerminalCover): { title: string; body?: string; action: string } {
  switch (cover.kind) {
    case "ended":
      return {
        title: cased("Terminal Session Ended", "Terminal Session ended"),
        body: endedText(cover.cause),
        action: "Start Terminal Session",
      };
    case "directory-unavailable":
      return {
        title: cased("Directory Unavailable", "Directory unavailable"),
        body: `Restore access and choose ${text.tryAgain}.`,
        action: text.tryAgain,
      };
    case "connecting":
      return { title: cover.again ? "Reconnecting…" : "Connecting…", action: text.tryAgain };
  }
}

/** What ended a Session, in the Machine's bounded facts only. */
function endedText(cause: SessionEnded | null): string {
  return cause === null ? "This Terminal Session is no longer available." : causeText(cause);
}

function causeText(cause: SessionEnded): string {
  switch (cause.kind) {
    case "exited":
      return `The shell exited with code ${cause.code}.`;
    case "signaled":
      return "A signal ended the shell.";
    case "end-all-sessions":
      return "End All Sessions ended this Pane’s Terminal Session and cleared its output.";
  }
}

/**
 * The alert that asks before a close, on both platforms. It names the Tab or Pane, as Home's
 * Kill Workspace names its Workspace, so it says which one it is about while it covers the grid.
 */
export function closeAlertText(alert: TabAlert): { title: string; body: string; action: string } {
  return alert.kind === "close-tab"
    ? {
        title: closeTitle(alert.tab.name),
        body: sessionsBody(alert.tab.panes.length),
        action: text.closeTab,
      }
    : {
        title: closeTitle(alert.pane.name),
        body: sessionsBody(1),
        action: text.closePane,
      };
}

function closeTitle(name: string): string {
  return cased(`Close “${name}”?`, `Close ${name}?`);
}

/** One Terminal Session per Pane. */
function sessionsBody(sessions: number): string {
  return sessions === 1
    ? "This ends its Terminal Session."
    : `This ends its ${sessions} Terminal Sessions.`;
}

/** What a refused command did not do: an alert title on iOS, a snackbar on Android. */
export function failureText(failure: TabFailure): string {
  switch (failure.command) {
    case "close-tab":
      return cased("Couldn’t Close This Tab", "Couldn’t close this Tab");
    case "close-pane":
      return cased("Couldn’t Close This Pane", "Couldn’t close this Pane");
    case "new-tab":
      return cased("Couldn’t Open a New Tab", "Couldn’t open a new Tab");
    case "new-pane":
      return cased("Couldn’t Open a New Pane", "Couldn’t open a new Pane");
  }
}
