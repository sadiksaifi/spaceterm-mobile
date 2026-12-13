import { useSyncExternalStore } from "react";

import { addTextSizeListener, type NameMetrics } from "@/modules/text-metrics";

import { nameBand, type NameBand } from "./canvas";

/**
 * Each change of the text size the system told of. The system tells the native module, which
 * measures at the new size from then on, so nothing here keys on React Native's font scale, whose
 * news of the change can come before the module's.
 */
let changes = 0;
const listeners = new Set<() => void>();
let heard = false;
const bands = new Map<string, NameBand>();

function subscribe(listener: () => void) {
  if (!heard) {
    heard = true;
    // Kept for the app's life, so a change while no canvas shows still counts.
    addTextSizeListener(() => {
      changes += 1;
      bands.clear();
      listeners.forEach((each) => each());
    });
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const changesSoFar = () => changes;

/**
 * The space under a tile for the name of each of `names`, as `measure` measures them in their
 * text style at the system's text size. It follows the text size as the person changes it.
 */
export function useNameBand(
  names: readonly string[],
  measure: (names: readonly string[]) => NameMetrics,
): NameBand {
  const change = useSyncExternalStore(subscribe, changesSoFar);
  const key = `${change}\n${names.join("\n")}`;
  let band = bands.get(key);
  if (band === undefined) {
    band = nameBand(measure(names));
    bands.set(key, band);
  }
  return band;
}
