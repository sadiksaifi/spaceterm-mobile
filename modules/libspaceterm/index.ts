import { NativeModule, requireNativeModule } from "expo";

/** The Machine an Invitation Link names. `machineId` stays the same for the same SpaceTerm Core. */
export type InvitedMachine = { machineId: string; machineName: string; address: string };

export type NativeInvitationReading =
  | ({ kind: "invitation" } & InvitedMachine)
  /** Not an Invitation Link, one for another edition of SpaceTerm, or an expired one. */
  | { kind: "unusable" }
  | ({ kind: "already-paired" } & InvitedMachine);

export type NativeJoinStart =
  | { kind: "joining"; join: string }
  | { kind: "unusable" }
  /** The network address is no DNS name or IP address with an optional port. */
  | { kind: "invalid-address" }
  | { kind: "unavailable" };

export type NativeJoinState =
  | { kind: "reaching" }
  /** The six digits the Machine shows too. */
  | { kind: "comparing"; code: string }
  /** The Machine did not answer. The join waits for `retryJoin` or `cancelJoin`. */
  | { kind: "paused" }
  | { kind: "paired"; machineId: string }
  /** The Machine declined, or the Comparison Code expired. */
  | { kind: "declined" }
  | { kind: "unreachable" }
  /**
   * This device has no room for another pairing. `unfinished` of those it holds are cancelled
   * pairings still waiting for their Machine to answer; `stopUnfinishedPairings` frees them.
   */
  | { kind: "full"; unfinished: number };

/** A Workspace as its Machine lists it. Paths start with `~` where they are in the home directory. */
export type NativeWorkspace = {
  id: string;
  name: string;
  directory: string;
  /** The Terminal Sessions that Kill Workspace ends. */
  terminalSessions: number;
  /** The Workspace as listed, which Rename and Kill send back. Opaque. */
  seen: string;
  tabs: NativeTab[];
};

/** What ended a Pane's Terminal Session, in the bounded facts the Machine sends. */
export type SessionEnded =
  | { kind: "exited"; code: number }
  | { kind: "signaled" }
  | { kind: "end-all-sessions" };

/** A Pane to read, with the `stamp` of the screen held of it, if any. */
export type NativePreviewTarget = { pane: string; known: string | null };

/**
 * What a read found of one Pane: the screen of its live Terminal Session; that the screen still
 * has the stamp sent; no screen this time, as the Session was busy; or a Session not started or
 * ended, which has no screen. `cause` is absent where the Machine gave none.
 */
export type NativePanePreview =
  | { pane: string; read: "screen"; screen: NativePaneScreen }
  | { pane: string; read: "unchanged" | "unavailable" | "not-started" }
  | { pane: string; read: "ended"; cause?: SessionEnded };

/**
 * A window onto a Pane's screen from its top-left. Its rows stop at the last that shows something;
 * a row with no runs is blank.
 */
export type NativePaneScreen = {
  /** Names the screen, to send back as `known`. Opaque. */
  stamp: string;
  /** The columns and rows the Machine sent. */
  columns: number;
  rowCount: number;
  /** The Pane's own grid. */
  sourceColumns: number;
  sourceRows: number;
  rows: NativeScreenRun[][];
  colors: NativeScreenColors;
};

/**
 * The colors of a Pane's Terminal Session, each `0xRRGGBB`: those the program chose show over the
 * Terminal Theme.
 */
export type NativeScreenColors = {
  /** The program's reverse video, across the whole screen. */
  reversed: boolean;
  foreground: number;
  background: number;
  cursor: number;
  cursorText: number;
  /** All 256 palette entries. */
  palette: readonly number[];
  foregroundOverridden: boolean;
  backgroundOverridden: boolean;
  cursorOverridden: boolean;
  /** The palette entries the program chose. */
  paletteOverridden: readonly number[];
};

/**
 * Consecutive cells drawn alike. A color is `#rrggbb` or a 256-color palette index; `null` is the
 * terminal's own.
 */
export type NativeScreenRun = {
  text: string;
  /**
   * The length in bytes of each cell's text, a wide cell followed by an empty one. Empty when each
   * character fills one cell.
   */
  cells: readonly number[];
  foreground: string | number | null;
  background: string | number | null;
  /** Foreground and background trade places. */
  inverse: boolean;
  bold: boolean;
  faint: boolean;
  italic: boolean;
  underline: "single" | "double" | "curly" | "dotted" | "dashed" | null;
  /** `null` is the text's color. */
  underlineColor: string | number | null;
  overline: boolean;
  strikethrough: boolean;
};

export type NativeTab = {
  id: string;
  /** Its Root Pane's name. */
  name: string;
  panes: NativePane[];
  /** What Close Tab sends back. Opaque. */
  seen: string;
};

/** `percent` runs from 0 to 100. */
export type NativePaneProgress =
  | { kind: "busy" | "error" | "paused"; percent: number }
  | { kind: "indeterminate" };

export type NativePane = {
  id: string;
  name: string;
  source: string | null;
  side: "right" | "down" | "left" | "up";
  /** Closing it would end work, as the Machine observes, else as the shell reports. */
  running: boolean;
  /** The work its program reports, null for none. Absent from a client that does not read it. */
  progress?: NativePaneProgress | null;
  /** What Close Pane sends back. Opaque. */
  seen: string;
};

export type NativeWorkspaceCreation =
  | { kind: "created"; workspaceId: string }
  /** The directory does not exist, so nothing was created. */
  | { kind: "missing-directory" }
  | { kind: "failed" };

export type NativePairedMachine = {
  id: string;
  name: string;
  address: string;
  /**
   * `core-too-old` and `app-too-old` say which side to update before the two can connect: the
   * Machine's SpaceTerm Core, or this app.
   */
  connection:
    | "connected"
    | "connecting"
    | "disconnected"
    | "core-too-old"
    | "app-too-old"
    | "unavailable";
  /** The Machine's Workspaces while it is connected and has sent them, `null` otherwise. */
  workspaces: NativeWorkspace[] | null;
};

type LibspacetermEvents = {
  /**
   * Something about the paired Machines, their Workspaces, or a join changed. Read them again to
   * see what.
   */
  onChange: () => void;
};

/**
 * libspaceterm on this device: Invitation Links, pairing, and the paired Machines. Its Saved
 * Connections and pairing secrets stay in native storage; JavaScript never sees a secret.
 */
export declare class LibspacetermModule extends NativeModule<LibspacetermEvents> {
  readInvitation(link: string): NativeInvitationReading;
  /** Starts pairing with the Machine of `link`, at `networkAddress` when it is not `null`. */
  join(link: string, networkAddress: string | null): NativeJoinStart;
  joinState(join: string): NativeJoinState;
  /**
   * Asks for access to Machines on the local network where the system wants the app to ask, and
   * resolves whether the app has it.
   */
  allowLocalNetwork(): Promise<boolean>;
  /** Tries a paused join again. `false` when the join is not paused or has expired. */
  retryJoin(join: string): boolean;
  /** Ends a join. A join the Machine approved meanwhile is unpaired again. */
  cancelJoin(join: string): Promise<void>;
  /**
   * Stops waiting for the Machines of cancelled pairings to answer, which frees their room.
   * Resolves whether every one stopped. A Machine that approved this device may still list it.
   */
  stopUnfinishedPairings(): Promise<boolean>;
  /** The paired Machines, in the order they were paired. */
  paired(): NativePairedMachine[];
  /** Each resolves `false` when no paired Machine has the id, or the change failed. */
  connect(machineId: string): Promise<boolean>;
  disconnect(machineId: string): Promise<boolean>;
  unpair(machineId: string): Promise<boolean>;
  /**
   * Each resolves `true` once the Machine has made the change, and `false` when it did not. `seen`
   * is from the listing the person saw: a Machine whose Workspace changed since refuses.
   */
  renameWorkspace(
    machineId: string,
    workspaceId: string,
    seen: string,
    name: string,
  ): Promise<boolean>;
  /** Ends the Workspace and every Terminal Session in it. */
  killWorkspace(machineId: string, workspaceId: string, seen: string): Promise<boolean>;
  /** The Machine's home directory, `null` when it did not answer. */
  directoryHome(machineId: string): Promise<string | null>;
  /**
   * The names of the directories in `path`, an absolute path on the Machine, unsorted. `null`
   * when the Machine cannot list it or did not answer.
   */
  listDirectory(machineId: string, path: string): Promise<string[] | null>;
  /**
   * Creates a Workspace named `name` in `path`, an absolute path on the Machine, with a shell
   * there in its first Tab. A missing directory is created first only with `createDirectory`.
   * `again` is as for `newTab`: Try Again creates no second Workspace.
   */
  createWorkspace(
    machineId: string,
    path: string,
    name: string,
    createDirectory: boolean,
    again: boolean,
  ): Promise<NativeWorkspaceCreation>;
  /**
   * Opens a Tab as the Workspace's last. `again` is Try Again of a New Tab that failed, which
   * opens no second Tab if the first opened with its answer lost. Resolves the new Tab, or `null`.
   */
  newTab(machineId: string, workspaceId: string, again: boolean): Promise<string | null>;
  /**
   * Adds a Pane to the right of `source`, one of the Tab's Panes, or below it with `down`. `again`
   * is as for `newTab`. Resolves the new Pane, or `null`.
   */
  newPane(
    machineId: string,
    workspaceId: string,
    tabId: string,
    source: string,
    down: boolean,
    again: boolean,
  ): Promise<string | null>;
  /** Moves the Tab just after `beside`, another Tab of its Workspace, or else just before it. */
  moveTab(
    machineId: string,
    workspaceId: string,
    tabId: string,
    beside: string,
    after: boolean,
  ): Promise<boolean>;
  /** Closes the Tab, or its Pane `paneId`, as listed with `seen`. `asked`: the person agreed. */
  close(
    machineId: string,
    workspaceId: string,
    tabId: string,
    paneId: string | null,
    seen: string,
    asked: boolean,
  ): Promise<boolean>;
  /**
   * A window `columns` by `rows` onto the screen of each Pane in `targets`, in the order asked. A
   * Pane that is gone, or whose answer did not arrive in time, is left out.
   */
  panePreviewWindows(
    machineId: string,
    targets: NativePreviewTarget[],
    columns: number,
    rows: number,
  ): Promise<NativePanePreview[]>;
}

export default requireNativeModule<LibspacetermModule>("Libspaceterm");
