import { useEffect, useId, useSyncExternalStore } from "react";

import {
  addTextSizeListener,
  type Title,
  type TitleLine,
  type TitleMetrics,
} from "@/modules/text-metrics";

import { nameBand, type NameBand } from "./canvas";

/** How a platform measures the names under its tiles: see `pane-name.<platform>.ts`. */
export type NameMeasure = {
  /** What of `title` its line depends on, which its line is kept by. */
  key: (title: Title) => string;
  measure: (titles: readonly Title[]) => TitleMetrics;
  /** The revision of the text size measures take now: see `TitleMetrics`. */
  revision: () => number;
  /** The space a name takes at the default text size, its room included: see `nameBand`. */
  label?: number;
};

/**
 * The most lines kept of titles no band shows now, the least recently used dropped first. The
 * lines of the titles each band shows now are kept whatever their number.
 */
const KEPT = 256;

/** The keys of the titles each band shows now, as of its last commit, by the band's `useId`. */
const shown = new Map<string, ReadonlySet<string>>();

/** The lines measured at one revision of the text size, by key, the least recently used first. */
type Kept = { revision: number; standard: number | null; lines: Map<string, TitleLine> };

const kept = new WeakMap<NameMeasure, Kept>();

const listeners = new Set<() => void>();
let heard = false;

function subscribe(listener: () => void) {
  if (!heard) {
    heard = true;
    // Kept for the app's life. A change before anything listens shows in the revision, which
    // React reads again as it subscribes.
    addTextSizeListener(() => listeners.forEach((each) => each()));
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Takes the lines of `titles` into `at`, measuring the titles it has no line for, all at once.
 * Gives their keys, or `null` where the measure finds the text size changed since `at`'s revision.
 */
function take(at: Kept, titles: readonly Title[], measure: NameMeasure): string[] | null {
  const byKey = new Map(titles.map((title) => [measure.key(title), title]));
  const missing = [...byKey].filter(([key]) => !at.lines.has(key));
  if (missing.length > 0 || at.standard === null) {
    const measured = measure.measure(missing.map(([, title]) => title));
    if (measured.revision !== at.revision) return null;
    at.standard = measured.standard;
    missing.forEach(([key], index) => at.lines.set(key, measured.lines[index]!));
  }
  return [...byKey.keys()];
}

/**
 * The lines of `titles` and their keys, each title measured once at each revision of the text
 * size, so a title new to the list is measured alone. When the text size changes, every title is
 * measured again.
 */
function linesOf(titles: readonly Title[], measure: NameMeasure) {
  const fresh = (): Kept => {
    const at = {
      revision: measure.revision(),
      standard: null,
      lines: new Map<string, TitleLine>(),
    };
    kept.set(measure, at);
    return at;
  };
  let at = kept.get(measure);
  if (at === undefined || at.revision !== measure.revision()) at = fresh();
  let keys = take(at, titles, measure);
  // The text size changed between reading its revision and measuring.
  if (keys === null) {
    at = fresh();
    keys = take(at, titles, measure) ?? [];
  }
  const lines: TitleLine[] = [];
  for (const key of keys) {
    const line = at.lines.get(key);
    if (line === undefined) continue;
    lines.push(line);
    // Used now, so dropped last.
    at.lines.delete(key);
    at.lines.set(key, line);
  }
  return { standard: at.standard ?? 0, lines, keys };
}

/** The measures to trim once the commit under way has registered every band and let go of those gone. */
const trimming = new Set<NameMeasure>();

/**
 * Trims `measure`'s lines once React has run every effect of the commit under way, so a band that
 * goes in the same commit as another comes drops none of the names the new one shows.
 */
function trimSoon(measure: NameMeasure) {
  if (trimming.size === 0) {
    queueMicrotask(() => {
      const each = [...trimming];
      trimming.clear();
      each.forEach(trim);
    });
  }
  trimming.add(measure);
}

/** Drops the least recently used lines of `measure` past `KEPT` of those no band shows now. */
function trim(measure: NameMeasure) {
  const at = kept.get(measure);
  if (at === undefined) return;
  const showing = new Set([...shown.values()].flatMap((each) => [...each]));
  let past = [...at.lines.keys()].filter((key) => !showing.has(key)).length;
  for (const key of at.lines.keys()) {
    if (past <= KEPT) break;
    if (showing.has(key)) continue;
    at.lines.delete(key);
    past -= 1;
  }
}

/**
 * The space under a tile for the names of `titles`, as `measure` measures them in their text style
 * at the system's text size: see `nameBand`. It follows the text size as the person changes it.
 */
export function useNameBand(titles: readonly Title[], measure: NameMeasure): NameBand {
  // Read for the render it asks for: the lines below read the revision again.
  useSyncExternalStore(subscribe, measure.revision);
  const band = useId();
  const { standard, lines, keys } = linesOf(titles, measure);
  // The titles a band shows count once it commits, so a render React drops keeps none of them.
  const showing = JSON.stringify(keys);
  useEffect(() => {
    shown.set(band, new Set(JSON.parse(showing) as string[]));
    trimSoon(measure);
  }, [band, measure, showing]);
  useEffect(
    () => () => {
      shown.delete(band);
      trimSoon(measure);
    },
    [band, measure],
  );
  return nameBand(standard, lines, measure.label);
}
