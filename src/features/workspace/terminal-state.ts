import type { SessionEnded, TerminalState } from "@/modules/terminal";

/**
 * How long a terminal may be connecting before its Pane says so, as on Desktop: a loss the Machine
 * comes back from in that time shows nothing but the frozen screen.
 */
export const NOTICE_AFTER = 1000;

/** What a Pane's page shows in place of its terminal, if anything. */
export type TerminalCover =
  /** The Session ended: Start Terminal Session and Close Pane. `starting` while a start is under way. */
  | { kind: "ended"; cause: SessionEnded | null; starting: boolean }
  /** The shell cannot start in the Pane's directory: Try Again and Close Pane. */
  | { kind: "directory-unavailable"; starting: boolean }
  /** The terminal has been connecting a while: Try Again. `again` once it had been live. */
  | { kind: "connecting"; again: boolean };

/** What a Pane's page knows of its terminal. */
export type TerminalWatch = {
  state: TerminalState | null;
  /** The last state that waits for a start, whose words stay while the start is under way. */
  dormant: Extract<TerminalState, { state: "ended" | "directory-unavailable" }> | null;
  /** The terminal was live since the page opened it. */
  wasLive: boolean;
  /** When it started connecting, or when typing went nowhere while it was. */
  since: number;
  /** Something typed went nowhere while it was connecting, which says so at once. */
  unsent: boolean;
};

export const NO_WATCH: TerminalWatch = {
  state: null,
  dormant: null,
  wasLive: false,
  since: 0,
  unsent: false,
};

/** `watch` once the terminal moved to `state` at `now`. */
export function watched(watch: TerminalWatch, state: TerminalState, now: number): TerminalWatch {
  const connecting = state.state === "connecting";
  return {
    state,
    dormant:
      state.state === "ended" || state.state === "directory-unavailable"
        ? state
        : state.state === "starting"
          ? watch.dormant
          : null,
    wasLive: watch.wasLive || state.state === "live",
    since: connecting && watch.state?.state === "connecting" ? watch.since : now,
    unsent: connecting && watch.state?.state === "connecting" && watch.unsent,
  };
}

/** `watch` once typing went nowhere. It says so only while the terminal is connecting. */
export function typedUnsent(watch: TerminalWatch): TerminalWatch {
  return watch.state?.state === "connecting" ? { ...watch, unsent: true } : watch;
}

/**
 * What covers the terminal at `now`. A Pane that waits for a start shows why; one that has been
 * connecting for `NOTICE_AFTER`, or that was typed into meanwhile, shows that it is.
 */
export function terminalCover(watch: TerminalWatch, now: number): TerminalCover | null {
  const { state, dormant } = watch;
  if (state === null) return null;
  const starting = state.state === "starting";
  if (dormant !== null && (starting || state === dormant)) {
    return dormant.state === "ended"
      ? { kind: "ended", cause: dormant.cause ?? null, starting }
      : { kind: "directory-unavailable", starting };
  }
  if (state.state === "connecting" && (watch.unsent || now - watch.since >= NOTICE_AFTER)) {
    return { kind: "connecting", again: watch.wasLive };
  }
  return null;
}

/** When `terminalCover` next changes by time alone, or `null` when it does not. */
export function coverDue(watch: TerminalWatch, now: number): number | null {
  if (watch.state?.state !== "connecting" || watch.unsent) return null;
  const due = watch.since + NOTICE_AFTER;
  return due > now ? due : null;
}
