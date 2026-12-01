import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import type { MachineClient, MachinesSnapshot, PaneScreen } from "@/shared/machines/model";

/** How long a card's screen stands before it is read again. */
export const PREVIEW_EVERY = 2000;
/**
 * A shown Pane whose Terminal Session is live with nothing on its screen yet, as a shell starting,
 * is read again this soon, for up to `FRESH_FOR` after a read starts over: its first text shows
 * within a read. A Session not started shows nothing until a device starts it, which the Machine's
 * list tells: see `told`.
 */
export const FRESH_EVERY = 250;
export const FRESH_FOR = 5000;

/** Whether the Session of `screen` is live with no text on its screen yet. */
const blank = (screen: PaneScreen) =>
  screen.session === "live" &&
  !screen.rows.some((row) => row.some((run) => run.text.trim() !== ""));

/** Whether a read left the screen out, or its live Session has no text on it yet. */
const awaited = (screen: PaneScreen | undefined) => screen === undefined || blank(screen);

/**
 * What a Pane shows for `read`, after `shown`, whichever read brought it: the shown Tab's own, or
 * `readAhead`. A Terminal Session that has just started has nothing on its screen until its shell
 * writes, some hundred milliseconds on. A Pane that said its Session had not started, or had
 * ended, keeps saying so until that text is there, so no empty screen shows in between. That
 * lasts `FRESH_FOR` from the first read that found the Session live and empty, by one clock a
 * Pane, which only text or another state of the Session ends: past it, a Session that is live
 * and writes nothing shows its empty screen.
 *
 * Reads answer out of order: one read ahead can take seconds, and answer after a later read of
 * the shown Tab. `asked` says where the read stands among all asked. One asked before a read
 * already taken says nothing: it shows no screen, `undefined`, and leaves the clock as it is.
 */
function settled(
  key: string,
  read: PaneScreen,
  shown: PaneScreen | undefined,
  asked: number,
  now: number,
) {
  const mark = marks.get(key);
  if (mark !== undefined && mark.asked > asked) return undefined;
  const holds = blank(read) && shown !== undefined && shown.session !== "live";
  const emptySince = holds ? (mark?.emptySince ?? now) : null;
  marks.set(key, { asked, emptySince });
  return emptySince !== null && now - emptySince < FRESH_FOR ? shown : read;
}

export type Screens = Readonly<Record<string, PaneScreen>>;

const NONE: Screens = {};

/**
 * The last screen read of each Pane, by Machine and Pane, above any one Workspace. Another
 * Workspace from the Workspaces sheet shows these at once while its own first read is under way.
 * It holds only Panes a paired Machine lists: see `pruneScreens`.
 */
const lastRead = new Map<string, PaneScreen>();
/**
 * The last read taken of each Pane, as it was `asked` among all reads, with when the Pane's
 * Session was first read live and empty while the Pane says what it said. Kept together, so a
 * read that answers late can neither show its screen nor start the clock again.
 */
const marks = new Map<string, { asked: number; emptySince: number | null }>();
let asks = 0;
/** Where a read about to be sent stands among all asked. */
const ask = () => (asks += 1);
const at = (machineId: string, pane: string) => `${machineId}/${pane}`;
/** Whether the Pane still says what it said before its Session started. */
const holds = (machineId: string, pane: string, now: number) =>
  now - (marks.get(at(machineId, pane))?.emptySince ?? -Infinity) < FRESH_FOR;
/** What each Pane in `read`, asked as `asked`, shows after `shownOf` it: see `settled`. */
const settle = (
  machineId: string,
  read: Screens,
  shownOf: (id: string) => PaneScreen | undefined,
  asked: number,
  now: number,
): Screens =>
  Object.fromEntries(
    Object.entries(read).flatMap(([id, screen]) => {
      const shows = settled(at(machineId, id), screen, shownOf(id), asked, now);
      return shows === undefined ? [] : [[id, shows]];
    }),
  );

/** Keeps the screens in `answer` of Panes in `listed`. */
const remember = (machineId: string, answer: Screens, listed: ReadonlySet<string>) =>
  Object.entries(answer).forEach(([id, screen]) => {
    if (listed.has(id)) lastRead.set(at(machineId, id), screen);
  });

/** Every Pane `snapshot` lists for `machineId`, as it lists them now or kept them from before. */
const listedBy = (snapshot: MachinesSnapshot, machineId: string): ReadonlySet<string> =>
  new Set(
    snapshot.machines
      .find((each) => each.id === machineId)
      ?.workspaces?.flatMap((each) => each.tabs.flatMap((tab) => tab.panes.map(({ id }) => id))),
  );

/** Lets go of the last screens of Panes `snapshot` no longer lists, and of unpaired Machines. */
export function pruneScreens(snapshot: MachinesSnapshot) {
  if (snapshot.starting) return;
  const listed = new Set(
    snapshot.machines.flatMap((machine) =>
      [...listedBy(snapshot, machine.id)].map((pane) => at(machine.id, pane)),
    ),
  );
  for (const each of lastRead.keys()) {
    if (!listed.has(each)) lastRead.delete(each);
  }
  for (const each of marks.keys()) {
    if (!listed.has(each)) marks.delete(each);
  }
}

/**
 * Reads the screens of `panes` before their Workspace shows, and keeps those of the Panes the
 * Machine still lists once they arrive.
 */
export async function readAhead(
  client: Pick<MachineClient, "panePreviews" | "getSnapshot">,
  machineId: string,
  panes: readonly string[],
) {
  if (panes.length === 0) return;
  const asked = ask();
  const read = await client.panePreviews(machineId, panes).catch(() => NONE);
  const shownOf = (id: string) => lastRead.get(at(machineId, id));
  const answer = settle(machineId, read, shownOf, asked, Date.now());
  remember(machineId, answer, listedBy(client.getSnapshot(), machineId));
}

/**
 * The last screens of the Workspace's `listed` Panes, by Pane, so a Tab shows its Panes' screens
 * at once when it comes back. While `reading` and the app is in front, the shown Tab's `panes` are
 * read again every `PREVIEW_EVERY`, or `FRESH_EVERY` while one shows no text yet, as a starting
 * shell does; the first read also reads every listed Pane with no screen yet, so a Tab shown for
 * the first time has its screens too. The reads start over at once when the shown Panes change,
 * or `told`, what the Machine's list says of them: a Terminal Session that starts, or a command
 * in it, changes the list before the next read is due. A Pane whose Session has just started
 * keeps what it said until its first text is read: see `settled`. A Pane keeps its screen while a
 * read leaves it out, as one that did not arrive in time, and until it is no longer listed. Until
 * its first read, a Pane shows the screen last read of it anywhere, as by `readAhead`.
 */
export function usePanePreviews(
  client: Pick<MachineClient, "panePreviews">,
  machineId: string,
  panes: readonly string[],
  reading: boolean,
  listed: readonly string[] = panes,
  told = "",
): Screens {
  const [screens, setScreens] = useState<Screens>(NONE);
  const [inFront, setInFront] = useState(AppState.currentState !== "background");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setInFront(state !== "background"),
    );
    return () => subscription.remove();
  }, []);

  const kept = listed.join(" ");
  const listedNow = useEffectEvent(() => listed);
  // What each Pane shows as a read answers.
  const shownNow = useEffectEvent((id: string) => screens[id] ?? lastRead.get(at(machineId, id)));
  // The listed Panes other than `ids` with no screen yet.
  const missing = useEffectEvent((ids: readonly string[]) =>
    listed.filter((id) => !ids.includes(id) && screens[id] === undefined),
  );

  const { panePreviews } = client;
  // The read under way. A new one waits for it, so switching Workspaces never stacks reads.
  const under = useRef<Promise<void>>(Promise.resolve());
  const wanted = panes.join(" ");
  useEffect(() => {
    if (!reading || !inFront || wanted === "") return;
    const ids = wanted.split(" ");
    const since = Date.now();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = (answer: Screens) => {
      const keep = new Set([...listedNow(), ...ids]);
      setScreens((last) =>
        Object.fromEntries(
          [...keep].flatMap((id) => {
            const screen = answer[id] ?? last[id];
            return screen === undefined ? [] : [[id, screen]];
          }),
        ),
      );
    };
    const next = (first: boolean) => {
      under.current = under.current.then(async () => {
        if (stopped) return;
        const more = first ? missing(ids) : [];
        const asked = ask();
        const read = await panePreviews(machineId, [...ids, ...more]).catch(() => NONE);
        if (stopped) return;
        const now = Date.now();
        const answer = settle(machineId, read, shownNow, asked, now);
        remember(machineId, answer, new Set(listedNow()));
        apply(answer);
        // A Pane that still says what it said is read soon for as long as it does.
        const fresh = now - since < FRESH_FOR;
        const soon = ids.some((id) => awaited(read[id]) && (fresh || holds(machineId, id, now)));
        timer = setTimeout(() => next(false), soon ? FRESH_EVERY : PREVIEW_EVERY);
      });
    };
    next(true);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [panePreviews, machineId, wanted, told, reading, inFront]);

  // A Pane no longer listed lets go of its screen.
  return useMemo(() => {
    const ids = kept === "" ? [] : kept.split(" ");
    const found = ids.flatMap((id) => {
      const screen = screens[id] ?? lastRead.get(at(machineId, id));
      return screen === undefined ? [] : [[id, screen] as const];
    });
    const same =
      found.length === Object.keys(screens).length &&
      found.every(([id, screen]) => screens[id] === screen);
    return same ? screens : Object.fromEntries(found);
  }, [screens, kept, machineId]);
}
