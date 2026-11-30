import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import type { MachineClient, PaneScreen } from "@/shared/machines/model";

/** How long a card's screen stands before it is read again. */
export const PREVIEW_EVERY = 2000;

export type Screens = Readonly<Record<string, PaneScreen>>;

const NONE: Screens = {};

/**
 * The last screens of the Workspace's `listed` Panes, by Pane, so a Tab shows its Panes' screens
 * at once when it comes back. While `reading` and the app is in front, the shown Tab's `panes` are
 * read again every `PREVIEW_EVERY`; the first read also reads every listed Pane with no screen yet,
 * so a Tab shown for the first time has its screens too. A Pane keeps its screen while a read
 * leaves it out, as one that did not arrive in time, and until it is no longer listed.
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
        apply(answer);
        timer = setTimeout(() => read(false), PREVIEW_EVERY);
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
    const ids = new Set(kept.split(" "));
    return Object.keys(screens).every((id) => ids.has(id))
      ? screens
      : Object.fromEntries(Object.entries(screens).filter(([id]) => ids.has(id)));
  }, [screens, kept]);
}
