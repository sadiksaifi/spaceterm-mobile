import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import type {
  MachineClient,
  MachinesSnapshot,
  PaneRead,
  PaneScreen,
  PreviewAsk,
  PreviewSize,
} from "@/shared/machines/model";

import type { Size } from "./canvas";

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
/**
 * The most Panes one preview request asks for, libspaceterm's `preview::MAX_WINDOW_PANES`: a Tab
 * of more has the Panes it asks for first in the first request.
 */
export const REQUEST_PANES = 32;
/**
 * How long a read in a Tab of more than `REQUEST_PANES` Panes waits for its canvas to say which
 * cards are on screen at the window's size, which it then asks for first. A canvas that says
 * nothing by then has its Panes read in the Tab's order.
 */
export const SHOWN_WAIT = 500;
/**
 * The longest one read waits, however often the window changes size meanwhile, each change
 * starting `SHOWN_WAIT` over, as while a split view's divider is dragged.
 */
export const SHOWN_MOST = 1000;
/** How often a read looks for the canvas's say while it waits. */
const SHOWN_EVERY = 50;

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
const NO_READS: Readonly<Record<string, PaneRead>> = {};
const NOWHERE: ReadonlySet<string> = new Set();

/**
 * The Panes whose cards a canvas last said are on screen, `null` until it has said, and whether it
 * said so at the window's size now, `window`: after the window changes size, it says again once it
 * has measured itself.
 */
export type OnScreen = { panes: ReadonlySet<string> | null; current: boolean; window: Size };

const ANYWHERE: OnScreen = { panes: NOWHERE, current: true, window: { width: 0, height: 0 } };

const sameSize = (one: Size, other: Size) =>
  one.width === other.width && one.height === other.height;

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
/**
 * The shown Tab's read under way for each Machine, which the next waits for, and the Machines with
 * a read ahead under way: one of each at a time, so large screens never fill a connection's queue.
 */
const polls = new Map<string, Promise<void>>();
const aheads = new Set<string>();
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

/**
 * What to ask of each group of Panes in `groups`, in order: in each, those `late`, which answered
 * Unavailable, first. Each goes with the stamp of the screen it shows, `held` for an answer that
 * the screen is unchanged.
 */
function asking(
  groups: readonly (readonly string[])[],
  late: ReadonlySet<string>,
  shownOf: (id: string) => PaneScreen | undefined,
) {
  const held = new Map<string, PaneScreen>();
  const asks: PreviewAsk[] = groups
    .flatMap((group) => [
      ...group.filter((id) => late.has(id)),
      ...group.filter((id) => !late.has(id)),
    ])
    .map((pane) => {
      const shown = shownOf(pane);
      if (shown?.stamp == null) return { pane, known: null };
      held.set(pane, shown);
      return { pane, known: shown.stamp };
    });
  return { asks, held };
}

/**
 * The screens `reply` brings, by Pane: one unchanged is the screen `held` of it, and one
 * unavailable is left out, as one that did not arrive in time, with the Panes it left out so.
 */
function screensOf(
  reply: Readonly<Record<string, PaneRead>>,
  held: ReadonlyMap<string, PaneScreen>,
) {
  const late: string[] = [];
  const read: Record<string, PaneScreen> = {};
  for (const [id, each] of Object.entries(reply)) {
    if (each === "unavailable") late.push(id);
    else if (each !== "unchanged") read[id] = each;
    else {
      const screen = held.get(id);
      if (screen !== undefined) read[id] = screen;
    }
  }
  return { read, late };
}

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

/** Lets go of every screen of `machineId`'s Panes, as of a Machine that sends none. */
function forget(machineId: string) {
  for (const map of [lastRead, marks]) {
    for (const each of map.keys()) {
      if (each.startsWith(`${machineId}/`)) map.delete(each);
    }
  }
}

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
 * Reads `size` of the screens of `panes` before their Workspace shows, and keeps those of the
 * Panes the Machine still lists once they arrive. One read ahead runs at a time for each Machine:
 * another asked meanwhile reads nothing.
 */
export async function readAhead(
  client: Pick<MachineClient, "panePreviews" | "getSnapshot">,
  machineId: string,
  panes: readonly string[],
  size: PreviewSize,
) {
  if (panes.length === 0 || aheads.has(machineId)) return;
  aheads.add(machineId);
  try {
    const shownOf = (id: string) => lastRead.get(at(machineId, id));
    const { asks, held } = asking([panes], new Set(), shownOf);
    const asked = ask();
    const reply = await client.panePreviews(machineId, asks, size).catch(() => NO_READS);
    if (reply === "unsupported") return forget(machineId);
    const { read } = screensOf(reply, held);
    const answer = settle(machineId, read, shownOf, asked, Date.now());
    remember(machineId, answer, listedBy(client.getSnapshot(), machineId));
  } finally {
    aheads.delete(machineId);
  }
}

/**
 * The Panes whose cards the canvas of Tab `tab` says are on screen: `tell` is its `onShown`, and
 * `read` the `onScreen` of `usePanePreviews`, its Panes `null` until that canvas has said, and
 * current while the window it measured itself in is `window`. Kept out of state, so a scroll
 * renders nothing.
 */
export function useTilesShown(tab: string | null, window: Size) {
  const told = useRef<{ tab: string; window: Size; panes: ReadonlySet<string> } | null>(null);
  return {
    tell: (panes: ReadonlySet<string>, measuredIn: Size) => {
      if (tab !== null) told.current = { tab, window: measuredIn, panes };
    },
    read: (): OnScreen => {
      const now = told.current;
      if (now === null || now.tab !== tab) return { panes: null, current: false, window };
      return { panes: now.panes, current: sameSize(now.window, window), window };
    },
  };
}

/**
 * The last screens of the Workspace's `listed` Panes, by Pane, so a Tab shows its Panes' screens
 * at once when it comes back. While `reading` and the app is in front, `size` of the shown Tab's
 * `panes` are read again every `PREVIEW_EVERY`, or `FRESH_EVERY` while one shows no text yet, as a
 * starting shell does. Each read also reads every listed Pane with no screen yet that no read has
 * answered for, after the shown ones, so a Tab shown for the first time has its screens too, though
 * a read is refused. The shown Panes whose cards are on screen, as `onScreen` says when a read
 * starts, go first, so a Tab of more Panes than one request takes has them in the first. In such
 * a Tab each read waits up to `SHOWN_WAIT` until `onScreen` is current, as after the window
 * changes size, then goes by what it last said, if anything, and waits no more for that until
 * the window changes size again. A Pane
 * that answered Unavailable goes first in its group in each read until one answers for it, and a
 * listed one goes in them even when not shown. A Machine that sends no previews shows none: its
 * screens go. The reads start over at once when the shown Panes or `size` change, or `told`, what
 * the Machine's list says of them: a Terminal Session that starts, or a command in it, changes the
 * list before the next read is due. A Pane whose Session has just started keeps what it said until
 * its first text is read: see `settled`. A Pane keeps its screen while a read leaves it out, as one
 * that did not arrive in time or was unavailable, and until it is no longer listed. Until its first
 * read, a Pane shows the screen last read of it anywhere, as by `readAhead`.
 */
export function usePanePreviews(
  client: Pick<MachineClient, "panePreviews">,
  machineId: string,
  panes: readonly string[],
  reading: boolean,
  size: PreviewSize,
  listed: readonly string[] = panes,
  told = "",
  onScreen: () => OnScreen = () => ANYWHERE,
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
  // Read as each read starts, so scrolling the canvas never starts the reads over.
  const onScreenNow = useEffectEvent(() => onScreen());
  // What each Pane shows as a read answers.
  const shownNow = useEffectEvent((id: string) => screens[id] ?? lastRead.get(at(machineId, id)));
  // The listed Panes other than `ids` with no screen yet.
  const missing = useEffectEvent((ids: readonly string[]) =>
    listed.filter((id) => !ids.includes(id) && screens[id] === undefined),
  );

  const { panePreviews } = client;
  // The Panes a read found unavailable and none has answered for since, asked first in the next.
  const late = useRef<ReadonlySet<string>>(new Set());
  // The Panes not shown read for a first screen until a read answers for them.
  const warming = useRef(new Set<string>());
  const wanted = panes.join(" ");
  const { columns, rows } = size;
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
    for (const id of missing(ids)) warming.current.add(id);
    // Only a Tab of more Panes than a request takes waits to know which come first. A report it
    // gave up waiting on at a window's size stays given up at that size, so the reads keep their
    // pace while nothing new is said, and wait again when the window changes size again.
    const busy = ids.length > REQUEST_PANES;
    let gaveUp: OnScreen | undefined;
    const shown = async () => {
      // The wait is for the window's size now: one that changes size meanwhile starts it over, up to
      // `SHOWN_MOST` in all. A read that waited that long gives up on nothing, so the next waits
      // again at the size then.
      let at = onScreenNow().window;
      let until = Date.now() + SHOWN_WAIT;
      const most = Date.now() + SHOWN_MOST;
      while (!stopped && Date.now() < most) {
        const said = onScreenNow();
        if (!sameSize(said.window, at)) {
          at = said.window;
          until = Date.now() + SHOWN_WAIT;
        }
        if (said.current) return;
        if (gaveUp?.panes === said.panes && sameSize(gaveUp.window, at)) return;
        if (Date.now() >= until) {
          gaveUp = said;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, SHOWN_EVERY));
      }
    };
    const next = () => {
      // A new read waits for the one under way, so switching Workspaces never stacks reads.
      const read = (polls.get(machineId) ?? Promise.resolve()).then(async () => {
        if (busy) await shown();
        if (stopped) return;
        const listedIds = listedNow();
        const others = [...warming.current, ...late.current].filter(
          (id) => !ids.includes(id) && listedIds.includes(id),
        );
        const seen = onScreenNow().panes ?? NOWHERE;
        const { asks, held } = asking(
          [
            ids.filter((id) => seen.has(id)),
            ids.filter((id) => !seen.has(id)),
            [...new Set(others)],
          ],
          late.current,
          shownNow,
        );
        const asked = ask();
        const reply = await panePreviews(machineId, asks, { columns, rows }).catch(() => NO_READS);
        if (stopped) return;
        if (reply === "unsupported") {
          forget(machineId);
          late.current = new Set();
          warming.current.clear();
          setScreens(NONE);
          timer = setTimeout(next, PREVIEW_EVERY);
          return;
        }
        const now = Date.now();
        const { read, late: unavailable } = screensOf(reply, held);
        // A Pane stays asked for until a read answers with its screen or its state: one left out,
        // as by a refused read, waits for the next as it was.
        const listedNowIds = new Set(listedNow());
        const answered = Object.keys(reply).filter((id) => !unavailable.includes(id));
        for (const id of answered) warming.current.delete(id);
        late.current = new Set(
          [...late.current, ...unavailable].filter(
            (id) => listedNowIds.has(id) && !answered.includes(id),
          ),
        );
        const answer = settle(machineId, read, shownNow, asked, now);
        remember(machineId, answer, listedNowIds);
        apply(answer);
        // A Pane that still says what it said is read soon for as long as it does.
        const fresh = now - since < FRESH_FOR;
        const soon = ids.some((id) => awaited(read[id]) && (fresh || holds(machineId, id, now)));
        timer = setTimeout(next, soon ? FRESH_EVERY : PREVIEW_EVERY);
      });
      // A read that failed leaves the next free to go.
      polls.set(
        machineId,
        read.catch(() => {}),
      );
    };
    next();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [panePreviews, machineId, wanted, told, reading, inFront, columns, rows]);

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
