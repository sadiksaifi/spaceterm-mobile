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
  /** `null` when the directory is in no repository, or its `HEAD` is detached. */
  branch: string | null;
  /** The Terminal Sessions that Kill Workspace ends. */
  terminalSessions: number;
  /** The Workspace as listed, which Rename and Kill send back. Opaque. */
  seen: string;
  tabs: NativeTab[];
  /** The Worktree the Workspace is pinned in, `null` for one pinned in no Worktree. */
  repository: NativeRepository | null;
  /** The Workspace Group it is in, `null` for none. */
  group: NativeGroup | null;
};

/** A Workspace Group as one Workspace carries it. The same `id` is the same Group on any Machine. */
export type NativeGroup = {
  id: string;
  name: string;
  /** When a person set `name`, in Unix milliseconds. The newest name is the one to show. */
  namedAt: number;
};

/**
 * A Pane's last screen, top-left first, with where its Terminal Session is. A row with no runs is
 * blank.
 */
export type NativePaneScreen = {
  pane: string;
  session: "live" | "not-started" | "ended";
  rows: NativeScreenRun[][];
};

/**
 * Consecutive cells drawn alike. A color is `#rrggbb` or a 256-color palette index; `null` is the
 * terminal's own.
 */
export type NativeScreenRun = {
  text: string;
  foreground: string | number | null;
  background: string | number | null;
  /** Foreground and background trade places. */
  inverse: boolean;
  bold: boolean;
  faint: boolean;
  italic: boolean;
  underline: boolean;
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

export type NativePane = {
  id: string;
  name: string;
  source: string | null;
  side: "right" | "down" | "left" | "up";
  /** Closing it would end work, as the Machine observes, else as the shell reports. */
  running: boolean;
  controlledElsewhere: boolean;
  /** What Close Pane sends back. Opaque. */
  seen: string;
};

export type NativeRepository = {
  /** The Main Worktree. */
  root: string;
  /** The Worktree that holds the Workspace's Pinned Directory, and its branch or short commit. */
  worktree: { path: string; name: string };
};

export type NativeWorktreeContext = {
  root: string;
  local: string[];
  remote: string[];
  checkedOut: string[];
  startFrom: string | null;
  template: string;
  home: string;
};

export type NativeWorkspaceCreation =
  | { kind: "created"; workspaceId: string }
  /** The directory does not exist, so nothing was created. */
  | { kind: "missing-directory" }
  | { kind: "failed" };

export type NativeWorktreeCreation =
  /** `workspaceId` is the Workspace the Machine opened in the new Worktree. */
  | { kind: "created"; workspaceId: string }
  | { kind: "invalid-name" }
  | { kind: "branch-exists" }
  | { kind: "not-empty" }
  | { kind: "failed" };

export type NativeWorktreeRemovalFailure =
  | "main"
  | "locked"
  | "missing"
  | "changed"
  | "changed-after-closing"
  | "interrupted"
  | "unanswered"
  | "failed";

/** What removing a Worktree deletes and closes. `boot` and `confirmation` go back with the remove. */
export type NativeWorktreeRemovalCheck =
  | {
      kind: "review";
      boot: string;
      confirmation: string;
      changes: boolean;
      submodules: boolean;
      tabs: number;
      sessions: number;
    }
  | { kind: "resumed"; removal: NativeWorktreeRemoval }
  | { kind: "failed"; failure: NativeWorktreeRemovalFailure };

export type NativeWorktreeRemoval =
  | { kind: "removed" }
  | { kind: "failed"; failure: NativeWorktreeRemovalFailure };

export type NativePairedMachine = {
  id: string;
  name: string;
  address: string;
  connection: "connected" | "connecting" | "disconnected" | "unavailable";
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
   * The last screens of `panes`. A Pane that shows nothing has no rows. A Pane whose screen did
   * not arrive in time is left out.
   */
  panePreviews(machineId: string, panes: string[]): Promise<NativePaneScreen[]>;
  /** `null` when the Machine did not answer. */
  worktreeContext(machineId: string, root: string): Promise<NativeWorktreeContext | null>;
  /** Reads nothing from the Machine. */
  worktreeLocation(template: string, home: string, root: string, branch: string): string | null;
  /**
   * `kind` is `new` or `new-from-remote` with `base` the branch to start from, `existing`, or
   * `remote` with `base` the remote branch to track. `home` is the Machine's, from
   * `worktreeContext`, which places a Location that starts with `~/`. The Machine opens a
   * Workspace in the new Worktree, in the Group of the Workspace `workspaceId`.
   */
  createWorktree(
    machineId: string,
    workspaceId: string,
    root: string,
    home: string,
    location: string,
    kind: "new" | "new-from-remote" | "existing" | "remote",
    name: string,
    base: string,
  ): Promise<NativeWorktreeCreation>;
  /** Changes nothing. */
  checkWorktreeRemoval(
    machineId: string,
    root: string,
    path: string,
  ): Promise<NativeWorktreeRemovalCheck>;
  /** `boot` and `confirmation` are from the `checkWorktreeRemoval` the person confirmed. */
  removeWorktree(
    machineId: string,
    root: string,
    path: string,
    boot: string,
    confirmation: string,
  ): Promise<NativeWorktreeRemoval>;
}

export default requireNativeModule<LibspacetermModule>("Libspaceterm");
