import type { MockMachine } from "./mock";
import type { Group, Pane, Tab, Worktree } from "./model";

const MAC_HOME = "/Users/you";
const LINUX_HOME = "/home/you";
const MOBILE = `${MAC_HOME}/Projects/spaceterm-mobile`;

/** A Pane as the mockups draw it: idle unless `running`. */
function pane(id: string, name: string, place: Partial<Pane> = {}): Pane {
  return {
    id,
    name,
    source: null,
    side: "right",
    running: false,
    ...place,
  };
}

/** A Tab named after its first Pane. */
function tab(id: string, panes: Pane[]): Tab {
  return { id, name: panes[0].name, panes };
}

/** A Worktree of the repository whose Main Worktree is `root`. */
function worktree(root: string, path: string, name: string): Worktree {
  return { root, path, name, main: path === root };
}

/** As SpaceTerm Core names the Group it opens for a repository's Worktrees. */
const MOBILE_GROUP: Group = { id: "g-mobile", name: "spaceterm-mobile", namedAt: 1 };

export const macbook: MockMachine = {
  id: "macbook-pro",
  name: "MacBook Pro",
  connection: "connected",
  home: MAC_HOME,
  directories: {
    "/": ["Applications", "Library", "System", "Users", "private", "var"],
    "/Users": ["Shared", "you"],
    [MAC_HOME]: ["Desktop", "Documents", "Downloads", "Projects", "scratch"],
    [`${MAC_HOME}/Desktop`]: [],
    [`${MAC_HOME}/Documents`]: ["notes", "talks"],
    [`${MAC_HOME}/Documents/notes`]: [],
    [`${MAC_HOME}/Documents/talks`]: [],
    [`${MAC_HOME}/Downloads`]: [],
    [`${MAC_HOME}/Projects`]: ["accesskit", "spaceterm-desktop", "spaceterm-mobile", "zed"],
    [`${MAC_HOME}/Projects/accesskit`]: ["crates", "platforms"],
    [`${MAC_HOME}/Projects/spaceterm-desktop`]: ["crates", "docs", "src"],
    [`${MAC_HOME}/Projects/spaceterm-mobile`]: ["assets", "modules", "src"],
    [`${MAC_HOME}/Projects/zed`]: ["crates", "docs"],
    [`${MAC_HOME}/scratch`]: [],
    "/var": ["log", "root", "tmp"],
    "/var/log": [],
    "/var/root": "unavailable",
    "/var/tmp": [],
  },
  branches: {
    [`${MAC_HOME}/Projects/accesskit`]: "main",
    [`${MAC_HOME}/Projects/spaceterm-desktop`]: "fix/sidebar",
    [`${MAC_HOME}/Projects/spaceterm-mobile`]: "main",
    [`${MAC_HOME}/Projects/zed`]: "main",
  },
  git: {
    [MOBILE]: {
      local: ["main", "feat/pairing", "feat/home", "fix/scroll"],
      remote: ["origin/main", "origin/feat/pairing", "origin/feat/themes", "origin/fix/scroll"],
    },
  },
  worktreeTemplate: "~/Projects/{repository}-{branch}",
  workspaces: [
    {
      id: "w-mobile",
      name: "spaceterm-mobile",
      directory: "~/Projects/spaceterm-mobile",
      branch: "main",
      terminalSessions: 14,
      // The mockups' example: Claude Code, a Tab of three Panes, and an idle shell. Between them,
      // SpaceTerm Desktop's split from its screenshots, wider than a phone, and a column of Panes
      // taller than one.
      tabs: [
        tab("t-claude", [pane("p-claude", "Claude Code", { running: true })]),
        tab("t-expo", [
          pane("p-expo", "expo start", { running: true }),
          pane("p-tests", "zsh", { source: "p-expo", side: "right" }),
          pane("p-log", "git log", { source: "p-tests", side: "down", running: true }),
        ]),
        tab("t-nvim", [
          pane("p-nvim-edit", "nvim", { running: true }),
          pane("p-nvim-tests", "tests", { source: "p-nvim-edit", side: "right" }),
          pane("p-nvim-zsh", "zsh", { source: "p-nvim-tests", side: "down" }),
          pane("p-nvim-log", "git log", { source: "p-nvim-tests", side: "right" }),
        ]),
        tab("t-logs", [
          pane("p-logs-tail", "logs", { running: true }),
          pane("p-logs-api", "api", { source: "p-logs-tail", side: "right" }),
          pane("p-logs-worker", "worker", { source: "p-logs-api", side: "down" }),
          pane("p-logs-db", "db", { source: "p-logs-worker", side: "down" }),
          pane("p-logs-zsh", "zsh", { source: "p-logs-db", side: "down" }),
        ]),
        tab("t-zsh", [pane("p-zsh", "zsh")]),
      ],
      worktree: worktree(MOBILE, MOBILE, "main"),
      group: MOBILE_GROUP,
      missing: null,
    },
    {
      id: "w-mobile-pairing",
      name: "spaceterm-mobile",
      directory: "~/Projects/spaceterm-mobile-feat-pairing",
      branch: "feat/pairing",
      terminalSessions: 1,
      tabs: [tab("t-pairing", [pane("p-pairing", "zsh")])],
      worktree: worktree(MOBILE, `${MOBILE}-feat-pairing`, "feat/pairing"),
      group: MOBILE_GROUP,
      missing: null,
    },
    {
      id: "w-mobile-scroll",
      name: "spaceterm-mobile",
      directory: "~/Projects/spaceterm-mobile-fix-scroll",
      branch: "fix/scroll",
      terminalSessions: 1,
      tabs: [tab("t-scroll", [pane("p-scroll", "zsh")])],
      // Removed with Git outside SpaceTerm, so the Machine lists it as missing.
      worktree: worktree(MOBILE, `${MOBILE}-fix-scroll`, "fix/scroll"),
      group: MOBILE_GROUP,
      missing: "worktree",
    },
    {
      id: "w-desktop",
      name: "spaceterm-desktop",
      directory: "~/Projects/spaceterm-desktop",
      branch: "fix/sidebar",
      terminalSessions: 3,
      tabs: [
        tab("t-cargo", [
          pane("p-cargo", "cargo run", { running: true }),
          pane("p-desktop-zsh", "zsh", { source: "p-cargo", side: "right" }),
          pane("p-nvim", "nvim", { source: "p-desktop-zsh", side: "down" }),
        ]),
      ],
      worktree: worktree(
        `${MAC_HOME}/Projects/spaceterm-desktop`,
        `${MAC_HOME}/Projects/spaceterm-desktop`,
        "fix/sidebar",
      ),
      group: null,
      missing: null,
    },
  ],
};

const buildServer: MockMachine = {
  id: "build-server",
  name: "build-server",
  connection: "connected",
  home: LINUX_HOME,
  directories: {
    "/": ["etc", "home", "srv", "var"],
    "/home": ["you"],
    [LINUX_HOME]: ["srv"],
    [`${LINUX_HOME}/srv`]: ["api", "worker"],
    [`${LINUX_HOME}/srv/api`]: ["cmd", "internal"],
    [`${LINUX_HOME}/srv/worker`]: [],
    "/etc": "unavailable",
    "/srv": [],
    "/var": ["log"],
    "/var/log": [],
  },
  branches: {
    [`${LINUX_HOME}/srv/api`]: "main",
    [`${LINUX_HOME}/srv/worker`]: "main",
  },
  workspaces: [
    {
      id: "w-api",
      name: "api",
      directory: "~/srv/api",
      branch: "main",
      terminalSessions: 2,
      tabs: [
        tab("t-api", [pane("p-api", "go run ./cmd/api", { running: true })]),
        tab("t-api-zsh", [pane("p-api-zsh", "zsh")]),
      ],
      worktree: worktree(`${LINUX_HOME}/srv/api`, `${LINUX_HOME}/srv/api`, "main"),
      group: null,
      missing: null,
    },
    {
      id: "w-logs",
      name: "logs",
      directory: "/var/log",
      terminalSessions: 1,
      tabs: [tab("t-logs", [pane("p-logs", "zsh")])],
      worktree: null,
      group: null,
      missing: null,
    },
  ],
};

const homeServer: MockMachine = {
  id: "home-server",
  name: "Home Server",
  connection: "not-connected",
  home: LINUX_HOME,
  directories: {},
  workspaces: [
    {
      id: "w-homelab",
      name: "homelab",
      directory: "~/homelab",
      terminalSessions: 1,
      tabs: [tab("t-homelab", [pane("p-homelab", "zsh")])],
      worktree: null,
      group: null,
      missing: null,
    },
  ],
};

/** The Machine Add Machine pairs in the mockups. */
export const macMini: MockMachine = {
  ...macbook,
  id: "mac-mini",
  name: "Mac mini",
  workspaces: [],
};

/**
 * The Machines each mock scenario pairs, chosen with `EXPO_PUBLIC_MOCK_DATA`. They follow the
 * mockups' examples.
 */
export const scenarios = {
  /** Three Machines, one of them not connected. */
  machines: [macbook, buildServer, homeServer],
  /** One connected Machine with no Workspaces, so New Workspace skips the Machine step. */
  "one-machine": [macMini],
  /** One Machine that is not connected. */
  "not-connected": [homeServer],
} satisfies Record<string, readonly MockMachine[]>;

export type Scenario = keyof typeof scenarios;
