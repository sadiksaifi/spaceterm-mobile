import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import type {
  MachineClient,
  Worktree,
  WorktreeRemoval,
  WorktreeRemovalFailure,
  WorktreeRemovalReview,
} from "@/shared/machines/model";

import { leaveRemoval } from "./left-removals";

export type RemovalClient = Pick<MachineClient, "checkWorktreeRemoval" | "removeWorktree">;

/** The alert Remove Worktree shows: what it deletes, to confirm, or why nothing was removed. */
export type RemovalAlert =
  | { kind: "confirm"; review: WorktreeRemovalReview }
  /** `checking`: the Machine could not say what removing deletes, so nothing was asked. */
  | { kind: "failed"; worktree: Worktree; failure: WorktreeRemovalFailure; checking: boolean };

export type RemoveWorktree = {
  alert: RemovalAlert | null;
  /**
   * Remove Worktree for the Workspace's Worktree. Absent for the Main Worktree, outside a
   * repository, while the Machine is not connected, and while a removal is under way on it.
   */
  start: (() => void) | undefined;
  /**
   * Remove in the alert, or Try Again after the Machine didn't answer a remove. Absent while the
   * Machine is not connected or has another removal under way.
   */
  confirm: (() => void) | undefined;
  /** Cancel or OK in the alert, or the alert closing by itself. */
  dismiss: () => void;
};

type Shown = { machine: string; workspace: string; alert: RemovalAlert };

/**
 * Remove Worktree asks the Machine what removing deletes and kills, and asks the person to confirm
 * that. The remove sends the check back, so the Machine refuses when anything changed since. The
 * alert closes before the Machine answers; the Workspace list shows the answer, and a refusal
 * becomes an alert that says why. The Machine kills the Workspace before Git removes the Worktree,
 * so a refusal for a Workspace that is gone goes to Home, where its screen went.
 */
export function useRemoveWorktree({
  client,
  machineId,
  workspaceId,
  worktree,
  connected,
  gone,
}: {
  client: RemovalClient;
  machineId: string;
  workspaceId: string;
  /** The Workspace's Worktree, `null` outside a repository. */
  worktree: Worktree | null;
  connected: boolean;
  /** Whether the Machine says Workspace `workspace` is gone, as of now. */
  gone: (machine: string, workspace: string) => boolean;
}): RemoveWorktree {
  // The screen stays when it changes Workspace, so each Workspace keeps its own alert.
  const key = `${machineId}/${workspaceId}`;
  const [shown, setShown] = useState<ReadonlyMap<string, Shown>>(new Map());
  // The Machines with a check or remove under way. A Machine keeps one check for each device, so
  // a second check on it, even from another Workspace, would undo the first.
  const [underway, setUnderway] = useState<ReadonlySet<string>>(new Set());
  // As of the last event, so a second tap before the next render starts nothing.
  const busy = useRef(new Set<string>());
  // Counts the visits to Workspaces, so a check that answers after its visit ended asks nothing.
  // Before paint, so an answer right after a change of Workspace already sees the new visit.
  const visit = useRef(0);
  useLayoutEffect(() => {
    visit.current += 1;
  }, [key]);
  // A refusal for a Workspace that went is Home's to show, as is one answered once this is gone.
  const left = (each: Shown) => each.alert.kind === "failed" && gone(each.machine, each.workspace);
  const here = shown.get(key);
  const alert = here === undefined || left(here) ? null : here.alert;
  const handed = useRef(new WeakSet<RemovalAlert>());
  const hand = (each: Shown) => {
    if (each.alert.kind !== "failed" || handed.current.has(each.alert)) return;
    handed.current.add(each.alert);
    leaveRemoval(each.alert);
  };
  useEffect(() => {
    for (const each of shown.values()) if (left(each)) hand(each);
  });
  // A screen that closes hands Home the refusals it kept for its Workspaces, shown or not.
  const mounted = useRef(true);
  const kept = useRef(shown);
  useEffect(() => {
    kept.current = shown;
  });
  const handAll = useEffectEvent(() => kept.current.forEach(hand));
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      handAll();
    };
  }, []);

  const keep = (test: (key: string, each: Shown) => boolean) =>
    setShown((current) => new Map([...current].filter(([other, each]) => test(other, each))));

  const mark = (machine: string, on: boolean) =>
    setUnderway((current) => {
      const next = new Set(current);
      if (on) next.add(machine);
      else next.delete(machine);
      return next;
    });

  const run = async (work: () => Promise<RemovalAlert | null>) => {
    const machine = machineId;
    const workspace = workspaceId;
    if (busy.current.has(machine)) return;
    busy.current.add(machine);
    mark(machine, true);
    const started = visit.current;
    const next = await work();
    busy.current.delete(machine);
    mark(machine, false);
    // A refusal still says why when the person comes back. A question for a visit that ended
    // would ask about what they may no longer be looking at.
    if (next === null || (next.kind === "confirm" && visit.current !== started)) return;
    if (!mounted.current) {
      if (next.kind === "failed") leaveRemoval(next);
      return;
    }
    const entry = { machine, workspace, alert: next };
    // Kept at once too: a screen that closes before this state renders still hands it to Home.
    kept.current = new Map(kept.current).set(key, entry);
    setShown((current) => new Map(current).set(key, entry));
  };

  /** The alert a remove's answer leaves: none when it removed the Worktree, which the list shows. */
  const answered = (removal: WorktreeRemoval, removed: Worktree): RemovalAlert | null =>
    removal.kind === "removed"
      ? null
      : { kind: "failed", worktree: removed, failure: removal.failure, checking: false };

  const check = (checked: Worktree) =>
    void run(async () => {
      // This check undoes the Machine's earlier ones, so the questions they asked go, and so does
      // this Workspace's alert, which a retry answers.
      keep(
        (other, each) =>
          other !== key && (each.machine !== machineId || each.alert.kind !== "confirm"),
      );
      const check = await client.checkWorktreeRemoval(machineId, checked);
      if (check.kind === "resumed") return answered(check.removal, checked);
      return check.kind === "review"
        ? { kind: "confirm", review: check.review }
        : { kind: "failed", worktree: checked, failure: check.failure, checking: true };
    });

  const free = connected && !underway.has(machineId);
  const confirm = (() => {
    if (alert === null || !free) return undefined;
    // The check sends a lost remove again first, which finds out what became of it.
    if (alert.kind === "failed") {
      return alert.failure === "unanswered" ? () => check(alert.worktree) : undefined;
    }
    const { review } = alert;
    return () =>
      void run(async () => {
        keep((other) => other !== key);
        const removal = await client.removeWorktree(machineId, review);
        return answered(removal, review.worktree);
      });
  })();

  return {
    alert,
    start:
      worktree !== null && !worktree.main && free && alert === null
        ? () => check(worktree)
        : undefined,
    confirm,
    dismiss: () => keep((other) => other !== key),
  };
}
