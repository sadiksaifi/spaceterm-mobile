import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

/** The Terminal Theme, as `#rrggbb`: the 8 normal, bright and faint ANSI colors among them. */
export type TerminalColors = {
  background: string;
  foreground: string;
  cursor: string;
  normal: readonly string[];
  bright: readonly string[];
  dim: readonly string[];
  dimForeground: string;
  brightForeground: string;
};

/** What ended a Pane's Terminal Session, in the bounded facts the Machine sends. */
export type SessionEnded =
  | { kind: "exited"; code: number }
  | { kind: "signaled" }
  | { kind: "end-all-sessions" };

/** Where the Pane's Terminal Session is, as the terminal last found it. */
export type TerminalState =
  /** Claiming the Pane, or waiting for its Machine. A screen shown before stays; typing goes nowhere. */
  | { state: "connecting" }
  | { state: "live" }
  /** No shell starts until `start`. `cause` is absent where the Machine gave none. */
  | { state: "ended"; cause?: SessionEnded }
  /** The shell cannot start in the Pane's directory. `start` tries it again. */
  | { state: "directory-unavailable" }
  /** `start` asked the Machine for a shell, which it has yet to show. */
  | { state: "starting" }
  | { state: "closed" };

/**
 * Android: whether Terminal Find is open, and while it is, how many matches it found and the
 * current one's place among them, from 1, once a step selected one.
 */
export type TerminalFind = { open: false } | { open: true; matches: number; current?: number };

/** What the terminal does on request, through its ref. */
export type TerminalHandle = {
  /** Starts a fresh shell in a Pane whose Session ended, or tries its directory again. */
  start(): Promise<void>;
  /** Claims the Pane again now while connecting. It never starts a shell. */
  retry(): Promise<void>;
  /** Cancels the Pane's upload of attached files, as its Cancel does. */
  cancelUpload(): Promise<void>;
  /**
   * Pastes the pasteboard's text as Command-V does on iOS and Control-Alt-V on Android, asking
   * first for a paste that could run commands. Reading the pasteboard may ask the person to allow
   * it.
   */
  paste(): Promise<void>;
  /**
   * Opens Terminal Find with the keyboard up for its query: on iOS in a bar over the terminal, on
   * Android with no query yet, for the top app bar's field, as `onFind` tells.
   */
  find(): Promise<void>;
  /** Android: finds `query` while Terminal Find is open, in either case. */
  findQuery(query: string): Promise<void>;
  /** Android: selects the next or previous match, and moves the view to show it. */
  findStep(step: "next" | "previous"): Promise<void>;
  /** Android: ends Terminal Find. The keyboard its query had goes back to the terminal. */
  closeFind(): Promise<void>;
  /** Android: does what Back does while `onTakesBack` says it takes it. */
  back(): Promise<void>;
};

export type UploadText = {
  attach: string;
  chooseFiles: string;
  photoLibrary: string;
  preparing: string;
  uploading: string;
  cancel: string;
  tryAgain: string;
  /** Cancel's label once the upload failed in a way Try Again cannot mend. */
  dismiss: string;
  insufficientSpace: string;
  notPermitted: string;
  inUse: string;
  damaged: string;
  unreadable: string;
  connectionLost: string;
  unsupported: string;
  failed: string;
};

export type TerminalProps = Pick<ViewProps, "style"> & {
  machineId: string;
  workspaceId: string;
  paneId: string;
  colors: TerminalColors;
  /** In points. */
  fontSize: number;
  /**
   * Where the grid lies, in points: `top` and `bottom` are what the bars over the view cover, and
   * the grid lies `lead` below the header, less above it, `vertical` above the bar and clear of the
   * keyboard, and `horizontal` in from the sides. The lines run on under the bars, and fade out
   * above the grid's top.
   */
  inset: { horizontal: number; vertical: number; top: number; bottom: number; lead: number };
  /**
   * Android: the top app bar's color, as `#rrggbb`. The lines fade into it in the gap above the
   * grid, from the bar's edge to the grid's top.
   */
  headerColor?: string;
  /** Whether a tap raises the keyboard. While false, the keyboard goes down. */
  active: boolean;
  /** What VoiceOver and TalkBack say for raising the keyboard. */
  keyboardLabel: string;
  /** What VoiceOver and TalkBack say of the line the cursor is on, after the line's text. */
  cursorLabel: string;
  /** Android: what TalkBack calls the terminal, whose lines it reads. */
  terminalLabel?: string;
  /**
   * The words of the alert before a paste that could run commands: `lines` explains a paste of
   * several lines, `risky` one that can change how the terminal behaves too.
   */
  pasteText: { title: string; lines: string; risky: string; confirm: string; cancel: string };
  /**
   * The words of the alert that tells a paste was larger than the Machine takes at once, so
   * nothing was sent. `{limit}` in `message` stands for that size.
   */
  pasteTooLargeText: { title: string; message: string; ok: string };
  /**
   * Android: the words of the dialog that tells a copy was too large for the clipboard, so
   * nothing was copied.
   */
  copyTooLargeText?: { title: string; message: string; ok: string };
  /**
   * The words of the alert that tells a copy could not read all of its lines, so nothing was
   * copied.
   */
  copyFailedText: { title: string; message: string; ok: string };
  /**
   * What programs may do with the pasteboard: put text there, and read it. Reading it may ask the
   * person to allow it.
   */
  clipboard: { writes: boolean; reads: boolean };
  /**
   * The words of the alert that tells, once, why programs' reads of the pasteboard are refused:
   * the system asked the person first, which outlasts the time the Machine waits. `settings`
   * opens the app's settings.
   */
  clipboardReadText: { title: string; message: string; settings: string; ok: string };
  /**
   * The words of attaching files from the key row and of the upload that sends them: the
   * attach button and its two sources, the upload's phases with `{size}` standing for every
   * picked file's size, its actions, and why it failed.
   */
  uploadText: UploadText;
  /** Each change of where the Pane's Terminal Session is, starting with the first. */
  onState?: (event: NativeSyntheticEvent<TerminalState>) => void;
  /**
   * Something typed went nowhere, as the terminal was not live, the connection could not take it,
   * or the Machine refused it as it restarts. `onState` has told the state it left first.
   */
  onUnsent?: () => void;
  /** Whether the pasteboard has text to paste, once shown and each time that changes. */
  onPasteboard?: (event: NativeSyntheticEvent<{ text: boolean }>) => void;
  /** A tap on a link to `url`, a web address, to open. */
  onOpenLink?: (event: NativeSyntheticEvent<{ url: string }>) => void;
  /**
   * Whether the Pane's upload of attached files shows, each time that changes, so what covers
   * the terminal can offer its Cancel.
   */
  onUpload?: (event: NativeSyntheticEvent<{ uploading: boolean }>) => void;
  /** Android: each change of Terminal Find, from `find` until it ends, as by Back. */
  onFind?: (event: NativeSyntheticEvent<TerminalFind>) => void;
  /**
   * Android: whether Back now closes Attach's menu, clears a Selection, then closes Find, rather
   * than leave the screen, each time that changes. Back then calls `back`.
   */
  onTakesBack?: (event: NativeSyntheticEvent<{ takes: boolean }>) => void;
  ref?: Ref<TerminalHandle>;
};

/**
 * A Pane's live terminal, drawn and typed into natively: the screens, the keys and the connection
 * never pass through JavaScript. It draws nothing until the Pane's first screen arrives, nor once
 * the Pane has no Terminal Session, so what is behind it shows then. Lengths are iOS's points and
 * Android's density-independent pixels.
 */
export const Terminal = requireNativeView<TerminalProps>("SpaceTermTerminal");
