import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import type { MachineClient, PaneScreen } from "@/shared/machines/model";

/** How long a card's screen stands before it is read again. */
export const PREVIEW_EVERY = 2000;
/**
 * A shown Pane with nothing on its screen yet, as a new Pane's shell starting, is read again this
 * soon, for up to `FRESH_FOR` after its Tab's Panes change: its first text shows within a read.
 */
export const FRESH_EVERY = 250;
export const FRESH_FOR = 5000;

/** Whether a screen has any text on it. */
const written = (screen: PaneScreen | undefined) =>
  screen?.rows.some((row) => row.some((run) => run.text.trim() !== "")) ?? false;

export type Screens = Readonly<Record<string, PaneScreen>>;

const NONE: Screens = {};

/**
 * The last screen read of each Pane, by Machine and Pane, above any one Workspace. Another
 * Workspace from the Workspaces sheet shows these at once while its own first read is under way.
 */
const lastRead = new Map<string, PaneScreen>();
const at = (machineId: string, pane: string) => `${machineId}/${pane}`;

const remember = (machineId: string, answer: Screens) =>
  Object.entries(answer).forEach(([id, screen]) => lastRead.set(at(machineId, id), screen));

/**
 * Reads the screens of `panes` before their Workspace shows. `listed` is every Pane the Machine
 * lists; the last screens of its other Panes go.
 */
export async function readAhead(
  client: Pick<MachineClient, "panePreviews">,
  machineId: string,
  panes: readonly string[],
  listed: readonly string[],
) {
  const kept = new Set(listed.map((pane) => at(machineId, pane)));
  for (const each of lastRead.keys()) {
    if (each.startsWith(`${machineId}/`) && !kept.has(each)) lastRead.delete(each);
  }
  if (panes.length === 0) return;
  remember(machineId, await client.panePreviews(machineId, panes).catch(() => NONE));
}

/**
 * The last screens of the Workspace's `listed` Panes, by Pane, so a Tab shows its Panes' screens
 * at once when it comes back. While `reading` and the app is in front, the shown Tab's `panes` are
 * read again every `PREVIEW_EVERY`, or `FRESH_EVERY` while one shows no text yet, as a new Pane
 * does; the first read also reads every listed Pane with no screen yet,
 * so a Tab shown for the first time has its screens too. A Pane keeps its screen while a read
 * leaves it out, as one that did not arrive in time, and until it is no longer listed. Until its
 * first read, a Pane shows the screen last read of it anywhere, as by `readAhead`.
 */
export function usePanePreviews(
  client: Pick<MachineClient, "panePreviews">,
  machineId: string,
  panes: readonly string[],
  reading: boolean,
  listed: readonly string[] = panes,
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
    const read = (first: boolean) => {
      under.current = under.current.then(async () => {
        if (stopped) return;
        const more = first ? missing(ids) : [];
        const answer = await panePreviews(machineId, [...ids, ...more]).catch(() => NONE);
        if (stopped) return;
        remember(machineId, answer);
        apply(answer);
        const fresh = Date.now() - since < FRESH_FOR && ids.some((id) => !written(answer[id]));
        timer = setTimeout(() => read(false), fresh ? FRESH_EVERY : PREVIEW_EVERY);
      });
    };
    read(true);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [panePreviews, machineId, wanted, reading, inFront]);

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
