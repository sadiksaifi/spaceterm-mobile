import type { SessionEnded } from "@/modules/libspaceterm";

export type ConnectionState =
  | "connected"
  | "reconnecting"
  | "still-not-connected"
  | "not-connected";

export type UnreachableState = Exclude<ConnectionState, "connected">;

export type Workspace = {
  id: string;
  name: string;
  directory: string;
  /** Absent when the directory is in no repository. */
  branch?: string;
  /** The Terminal Sessions that Kill Workspace ends. */
  terminalSessions: number;
  /**
   * Opaque. Changes whenever what Rename or Kill acts on changes: the name, or the Panes and
   * Terminal Sessions Kill ends. Absent where the Machine client keeps none, as in the mock.
   */
  revision?: string;
  /** In the order the Machine keeps them. */
  tabs: readonly Tab[];
  /** The Worktree the directory is in, `null` outside a repository. */
  worktree: Worktree | null;
  /** The Group it sits in on Home and in the Workspaces sheet, `null` for none. */
  group: Group | null;
  /** What of the directory is gone, `null` while it is there. */
  missing: "worktree" | "directory" | null;
};

/**
 * Workspaces shown together under one name. The same Group can span Machines; where they name it
 * differently, the newest name wins.
 */
export type Group = {
  id: string;
  name: string;
  /** When the name was set, in milliseconds since the Unix epoch. */
  namedAt: number;
};

/** The side of the Pane it was placed beside that a Pane takes. */
export type PaneSide = "right" | "down" | "left" | "up";

/** The sides New Pane can split a Pane to, as SpaceTerm Desktop splits them. */
export type SplitSide = Extract<PaneSide, "right" | "down">;

export type Pane = {
  id: string;
  /** The title a program set, else the command running, else the shell. */
  name: string;
  /** The Pane this one was placed beside, `null` for the first. The split is drawn from these. */
  source: string | null;
  side: PaneSide;
  /** Closing the Pane would end work the Machine sees, so it asks first. */
  running: boolean;
  /** The work its program reports, as SpaceTerm Desktop shows it. Absent while it reports none. */
  progress?: PaneProgress;
  /** Opaque. Changes whenever what Close Pane ends changes. Absent in the mock. */
  revision?: string;
};

/**
 * The work a Pane's program reports, by OSC 9;4 or by animating its title. `percent` runs from 0
 * to 100. Busy work says how far it has come; indeterminate work does not.
 */
export type PaneProgress =
  | { kind: "busy" | "error" | "paused"; percent: number }
  | { kind: "indeterminate" };

export type Tab = {
  id: string;
  /** Its first Pane's name. */
  name: string;
  /** In the order the Machine keeps them. The first is the Tab's own. */
  panes: readonly Pane[];
  /** Opaque. Changes whenever what Close Tab ends changes. Absent in the mock. */
  revision?: string;
};

/**
 * Where a Pane's Terminal Session is. A new Pane has none until a device shows its terminal, which
 * this app does not yet.
 */
export type PaneSession = "live" | "not-started" | "ended";

/**
 * A Pane's last screen, top-left first, cropped to what the Machine sends. A Session that has not
 * started or has ended has no screen: no rows, no stamp, no colors and every size 0.
 */
export type PaneScreen = {
  session: PaneSession;
  /** What ended an ended Session, where the Machine says. */
  cause?: SessionEnded;
  /** Names the screen, sent back so the Machine does not send it again unchanged. Opaque. */
  stamp: string | null;
  /** The columns and rows the Machine sent, at most those asked for and the Pane's own. */
  columns: number;
  rowCount: number;
  /**
   * The Pane's own grid. A run's background out to the last column reaches the card's edge only
   * when every column was sent.
   */
  sourceColumns: number;
  sourceRows: number;
  /** Up to the last row that shows something. A row with no runs is blank. */
  rows: readonly (readonly ScreenRun[])[];
  colors: ScreenColors | null;
};

/** A Session not started or ended, for `cause` where the Machine says, which has no screen. */
export function noScreen(session: Exclude<PaneSession, "live">, cause?: SessionEnded): PaneScreen {
  return {
    session,
    ...(cause === undefined ? {} : { cause }),
    stamp: null,
    columns: 0,
    rowCount: 0,
    sourceColumns: 0,
    sourceRows: 0,
    rows: [],
    colors: null,
  };
}

/**
 * The colors of a Pane's Terminal Session, each `0xRRGGBB`. Those its program chose show over the
 * Terminal Theme.
 */
export type ScreenColors = {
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

/** A Pane to read, with the stamp of the screen held of it, if any. */
export type PreviewAsk = { pane: string; known: string | null };

/** How many columns and rows of each Pane's screen a read asks for. */
export type PreviewSize = { columns: number; rows: number };

/**
 * What a read found of a Pane: its screen; that the screen still has the stamp asked with; or no
 * screen this time, as its Session was busy.
 */
export type PaneRead = PaneScreen | "unchanged" | "unavailable";

/**
 * A run's color: `#rrggbb`, or an index into the Session's 256-color palette, whose first 16
 * entries the Terminal Theme sets unless its program chose them.
 */
export type RunColor = string | number;

/** Consecutive cells drawn alike. `null` is the Terminal Theme's own color. */
export type ScreenRun = {
  text: string;
  /**
   * The length in bytes of each cell's text, a wide cell followed by an empty one. Empty when each
   * character fills one cell.
   */
  cells: readonly number[];
  foreground: RunColor | null;
  background: RunColor | null;
  /** Foreground and background trade places. */
  inverse: boolean;
  bold: boolean;
  faint: boolean;
  italic: boolean;
  underline: "single" | "double" | "curly" | "dotted" | "dashed" | null;
  /** `null` is the text's color. */
  underlineColor: RunColor | null;
  overline: boolean;
  strikethrough: boolean;
};

export type Worktree = {
  /** The Main Worktree of its repository, as the Machine's path. */
  root: string;
  /** The Worktree's own root, as the Machine's path. */
  path: string;
  /** The branch it has checked out, or the short commit of a detached `HEAD`. */
  name: string;
  /** It is the Main Worktree, which Remove Worktree cannot remove. */
  main: boolean;
};

/** What New Worktree reads from the Machine to fill its form. */
export type WorktreeContext = {
  root: string;
  /** Newest first. */
  local: readonly string[];
  /** Remote branches the repository has fetched, such as `origin/topic`, newest first. */
  remote: readonly string[];
  /** Local branches a Worktree has checked out. */
  checkedOut: readonly string[];
  /** The branch Start From holds as the form opens, `null` with no local branch. */
  startFrom: string | null;
  /** The Machine's rule for where a Worktree goes, and its home directory. Opaque here. */
  template: string;
  home: string;
};

/** The branch a new Worktree checks out. */
export type NewWorktreeBranch =
  | { kind: "new"; name: string; base: string; baseIsRemote: boolean }
  | { kind: "existing"; name: string }
  /** A new local branch `name` that tracks the fetched remote branch `remote`. */
  | { kind: "remote"; remote: string; name: string };

export type WorktreeCreation =
  /** The Worktree exists, with `workspaceId` the Workspace that opened in it. */
  | { kind: "created"; workspaceId: string }
  | { kind: "invalid-name" }
  | { kind: "branch-exists" }
  /** The Machine cannot use the Location: it is not empty, or not a place it can create one. */
  | { kind: "not-empty" }
  | { kind: "failed" };

/** What Remove Worktree deletes and closes, as the Machine checked it. */
export type WorktreeRemovalReview = {
  worktree: Worktree;
  /** It has uncommitted changes or untracked files. */
  changes: boolean;
  /** It has submodule checkouts. */
  submodules: boolean;
  /** The Workspaces in it, which the remove kills, and the Terminal Sessions it ends. */
  workspaces: number;
  sessions: number;
  /** Opaque. Names the check, so the Machine refuses a remove when anything changed since. */
  confirmation: string;
};

/** Why a Worktree was not removed, or could not be checked. */
export type WorktreeRemovalFailure =
  | "main"
  | "locked"
  /** Git no longer lists it. */
  | "missing"
  /** It, its Workspaces, or their Terminal Sessions changed after the check. Nothing was removed. */
  | "changed"
  /** It changed after its Workspaces were killed, so Git kept it. */
  | "changed-after-closing"
  /** The Machine stopped before it confirmed the result. */
  | "interrupted"
  /** The remove went out and no answer came back, so it may have removed the Worktree. */
  | "unanswered"
  /** The Machine did not answer, or refused for another reason. */
  | "failed";

export type WorktreeRemovalCheck =
  | { kind: "review"; review: WorktreeRemovalReview }
  /** An earlier remove of it whose answer was lost went again, and this is its answer. */
  | { kind: "resumed"; removal: WorktreeRemoval }
  | { kind: "failed"; failure: WorktreeRemovalFailure };

export type WorktreeRemoval =
  | { kind: "removed" }
  | { kind: "failed"; failure: WorktreeRemovalFailure };

/** What New Tab comes to: the Tab it opened, or a failure. */
export type NewTabResult = { kind: "done"; tab: string } | { kind: "failed" };

/** What New Pane comes to: the Pane it added, or a failure. */
export type NewPaneResult = { kind: "done"; pane: string } | { kind: "failed" };

/** What a view needs to name a Machine and open its settings. */
export type MachineRef = { id: string; name: string };

/**
 * A paired Machine as this device sees it. A connected Machine has answered, so its list is
 * known. Any other Machine has the list kept from an earlier run, or `null` when none was kept.
 */
export type Machine = MachineRef &
  (
    | { connection: "connected"; workspaces: readonly Workspace[] }
    | {
        connection: UnreachableState;
        workspaces: readonly Workspace[] | null;
      }
  );

export type MachinesSnapshot = {
  /** Paired Machines, in the order they were paired. */
  machines: readonly Machine[];
  /** True from app start until a Machine answers or every Machine's first tries fail. */
  starting: boolean;
};

export type DirectoryEntry = { name: string; path: string };

/**
 * One directory of a Machine, as the Machine lists it. Paths are as the Machine shows them, with
 * `~` for the home directory and a trailing slash. `parent` is `null` at the root.
 */
export type DirectoryListing =
  | {
      kind: "listed";
      path: string;
      parent: string | null;
      directories: readonly DirectoryEntry[];
    }
  /** The Machine cannot list the directory, for example without permission. */
  | { kind: "unavailable"; path: string; parent: string | null };

export type CreateWorkspaceResult =
  | { kind: "created"; workspaceId: string }
  /** The directory does not exist. Asking again with `createDirectory` creates it first. */
  | { kind: "missing-directory"; directory: string }
  | { kind: "failed" };

/** What an Invitation Link says about the Machine it pairs with. */
export type Invitation = { machineId: string; machineName: string; address: string };

/** What this device makes of an Invitation Link before it pairs. */
export type InvitationReading =
  | { kind: "invitation"; invitation: Invitation }
  /** The link is not an Invitation Link, or it was used or expired. */
  | { kind: "unusable" }
  /** The link is for a Machine this device has paired already. */
  | { kind: "already-paired"; invitation: Invitation };

/** How a pairing ends. A Machine that stops answering while it waits is `unreachable`. */
export type PairingOutcome =
  | { kind: "paired"; machine: MachineRef }
  /** The Machine declined, or the Comparison Code expired. */
  | { kind: "declined" }
  | { kind: "unreachable" };

/**
 * A pairing the Machine has started. The person compares `code` with the one the Machine shows and
 * approves it there. `cancel` ends the pairing; `outcome` then never settles.
 */
export type Pairing = {
  kind: "comparing";
  code: string;
  outcome: Promise<PairingOutcome>;
  cancel: () => void;
};

/**
 * How a pairing starts: the Machine shows a code, cannot be reached, or this device has no room
 * for another pairing. `unfinished` of the pairings it holds are cancelled ones still waiting for
 * their Machine to answer.
 */
export type PairingStart = Pairing | { kind: "unreachable" } | { kind: "full"; unfinished: number };

/** What a command that changes a Workspace comes to. `failed` covers a Machine that did not answer. */
export type CommandResult = { kind: "done" } | { kind: "failed" };

/**
 * What this device can ask of its Machines. Members are functions, not methods, so a screen can
 * pass one on without binding it. A recoverable failure is a result, never a rejection.
 */
export type MachineClient = {
  getSnapshot: () => MachinesSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Lists `path`, which can start with `~` for the home directory. */
  listDirectory: (machineId: string, path: string) => Promise<DirectoryListing>;
  /**
   * Opens a Workspace in `directory`, which can start with `~`. `again` is Try Again of a create
   * that failed: the Machine may have created that Workspace with its answer lost, and then
   * creates no second one.
   */
  createWorkspace: (
    machineId: string,
    directory: string,
    options?: { createDirectory?: boolean; again?: boolean },
  ) => Promise<CreateWorkspaceResult>;
  /**
   * `workspace` is as the person saw it, from a snapshot. The Machine refuses a Rename when the
   * Workspace was renamed since, and a Kill when it gained or lost a Terminal Session since, so
   * nothing changes that the person did not see.
   */
  renameWorkspace: (
    machineId: string,
    workspace: Workspace,
    name: string,
  ) => Promise<CommandResult>;
  killWorkspace: (machineId: string, workspace: Workspace) => Promise<CommandResult>;
  /**
   * Opens a Tab with a shell as the Workspace's last Tab. `again` is Try Again of a New Tab that
   * failed: the Machine may have opened that Tab with its answer lost, and then opens no second
   * one.
   */
  newTab: (machineId: string, workspace: Workspace, again: boolean) => Promise<NewTabResult>;
  /**
   * Adds a Pane with a shell to `tab`, as its last Pane, split from `source`, one of its Panes,
   * to `side` of it. `again` is as for `newTab`, with the `source` and `side` of the New Pane that
   * failed.
   */
  newPane: (
    machineId: string,
    workspace: Workspace,
    tab: Tab,
    source: Pane,
    side: SplitSide,
    again: boolean,
  ) => Promise<NewPaneResult>;
  /**
   * Moves `tab` just before or after `beside`, another Tab of its Workspace, in the order the
   * Machine keeps for every device.
   */
  moveTab: (
    machineId: string,
    workspace: Workspace,
    tab: Tab,
    beside: Tab,
    side: "before" | "after",
  ) => Promise<CommandResult>;
  /**
   * `tab` and `pane` are as the person saw them. The Machine refuses when what the close ends has
   * changed since, so no Terminal Session ends that the person was not shown. `asked` is whether
   * the person agreed to the close; without it, the Machine also refuses where it can tell that a
   * command started since.
   */
  closeTab: (
    machineId: string,
    workspace: Workspace,
    tab: Tab,
    asked: boolean,
  ) => Promise<CommandResult>;
  closePane: (
    machineId: string,
    workspace: Workspace,
    tab: Tab,
    pane: Pane,
    asked: boolean,
  ) => Promise<CommandResult>;
  /**
   * What a read of `size` of each Pane's screen in `asks` finds, by Pane, for their cards, the
   * Panes read in the order asked. A Pane whose answer did not arrive in time is left out.
   * `unsupported` from a Machine that sends no previews, whose cards show none.
   */
  panePreviews: (
    machineId: string,
    asks: readonly PreviewAsk[],
    size: PreviewSize,
  ) => Promise<Readonly<Record<string, PaneRead>> | "unsupported">;
  /** The branches and rule New Worktree needs, or `null` when the Machine did not answer. */
  worktreeContext: (machineId: string, worktree: Worktree) => Promise<WorktreeContext | null>;
  /** Where the Machine's rule places a Worktree for `branch`, `null` when the rule gives none. */
  worktreeLocation: (context: WorktreeContext, branch: string) => string | null;
  /**
   * Creates a Worktree at `location`, which can start with `~/`, and opens a Workspace in it, in
   * the Group of `workspace` or else a new Group named for the repository.
   */
  createWorktree: (
    machineId: string,
    workspace: Workspace,
    context: WorktreeContext,
    request: { branch: NewWorktreeBranch; location: string },
  ) => Promise<WorktreeCreation>;
  /** What removing `worktree` deletes and kills, for the person to confirm. Changes nothing. */
  checkWorktreeRemoval: (machineId: string, worktree: Worktree) => Promise<WorktreeRemovalCheck>;
  /** Removes the Worktree `review` names, killing every Workspace in it. */
  removeWorktree: (machineId: string, review: WorktreeRemovalReview) => Promise<WorktreeRemoval>;
  /** Closes this device's connection to a Machine. Nothing on the Machine changes. */
  disconnect: (machineId: string) => void;
  /**
   * Tries to reach a Machine that is not connected. It is reconnecting until the try ends, then
   * connected or still not connected; the promise settles then.
   */
  connect: (machineId: string) => Promise<void>;
  /** Stops and starts SpaceTerm Core, which ends its Terminal Sessions and keeps its Workspaces. */
  restartCore: (machineId: string) => Promise<CommandResult>;
  /**
   * Removes the Machine from this device, connected or not. Connecting to it again needs a new
   * Invitation Link.
   */
  unpair: (machineId: string) => void;
  /** Reads an Invitation Link on this device, without asking the Machine. */
  readInvitation: (link: string) => InvitationReading;
  /**
   * Asks the Machine of an Invitation Link to pair with this device, at `networkAddress` when it is
   * given and at the link's address otherwise. Aborting `signal` ends the pairing at any point, as
   * `Pairing.cancel` does; nothing settles after.
   */
  pair: (
    link: string,
    networkAddress: string | null,
    options?: { signal?: AbortSignal },
  ) => Promise<PairingStart>;
  /**
   * Stops waiting for the Machines of cancelled pairings to answer, which frees the room they hold.
   * Resolves whether every one stopped. A Machine that approved this device may still list it, so
   * call it only once the person confirms.
   */
  stopUnfinishedPairings: () => Promise<boolean>;
};
