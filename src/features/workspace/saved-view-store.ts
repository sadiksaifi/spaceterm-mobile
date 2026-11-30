import { NO_SAVED_VIEW, zoomed, type SavedView } from "./saved-view";

/** The device's key-value storage: read synchronously once, written asynchronously. */
export type ViewStorage = {
  getItemSync: (key: string) => string | null;
  setItem: (key: string, value: string) => Promise<void>;
};

/** Saved views by Machine, then by Workspace. */
type Views = Readonly<Record<string, Readonly<Record<string, SavedView>>>>;

export type SavedViews = {
  /** The saved view of a Workspace, the same object until it changes. */
  get: (machineId: string, workspaceId: string) => SavedView;
  subscribe: (listener: () => void) => () => void;
  select: (machineId: string, workspaceId: string, tab: string) => void;
  /** Zooms `tab` into `pane`, or out with `null`. */
  zoom: (machineId: string, workspaceId: string, tab: string, pane: string | null) => void;
  set: (machineId: string, workspaceId: string, view: SavedView) => void;
  /** Sets the view `next` makes of the one saved now, which may be newer than a render's. */
  update: (machineId: string, workspaceId: string, next: (view: SavedView) => SavedView) => void;
  /** Forgets every Workspace `keep` does not keep. */
  prune: (keep: (machineId: string, workspaceId: string) => boolean) => void;
  /** Writes what has not been written yet, now. */
  flush: () => Promise<void>;
};

const KEY = "workspace-views";
/** Changes this close together go to the disk in one write. */
const WRITE_DELAY = 400;

/**
 * The saved views of every Workspace, read from `storage` once and kept in memory. A change
 * shows at once and goes to the disk shortly after, together with the changes around it. A write
 * that fails changes nothing on screen. Views that could not be read are never written over.
 */
export function createSavedViews(
  storage: ViewStorage,
  { delay = WRITE_DELAY }: { delay?: number } = {},
): SavedViews {
  let readable = true;
  let stored: string | null = null;
  try {
    stored = storage.getItemSync(KEY);
  } catch {
    readable = false;
  }
  let views = read(stored);
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();

  const write = () => {
    timer = undefined;
    const value = JSON.stringify(views);
    writing = writing.then(() => storage.setItem(KEY, value)).catch(() => {});
    return writing;
  };

  const change = (next: Views) => {
    if (next === views) return;
    views = next;
    for (const listener of listeners) listener();
    if (!readable) return;
    clearTimeout(timer);
    timer = setTimeout(write, delay);
  };

  const get = (machineId: string, workspaceId: string) =>
    views[machineId]?.[workspaceId] ?? NO_SAVED_VIEW;

  const set = (machineId: string, workspaceId: string, view: SavedView) => {
    if (get(machineId, workspaceId) === view) return;
    change({ ...views, [machineId]: { ...views[machineId], [workspaceId]: view } });
  };

  return {
    get,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    select: (machineId, workspaceId, tab) => {
      const saved = get(machineId, workspaceId);
      if (saved.tab !== tab) set(machineId, workspaceId, { ...saved, tab });
    },
    zoom: (machineId, workspaceId, tab, pane) =>
      set(machineId, workspaceId, zoomed(get(machineId, workspaceId), tab, pane)),
    set,
    update: (machineId, workspaceId, next) =>
      set(machineId, workspaceId, next(get(machineId, workspaceId))),
    prune: (keep) => {
      let pruned = false;
      const next: Record<string, Record<string, SavedView>> = {};
      for (const [machineId, workspaces] of Object.entries(views)) {
        for (const [workspaceId, view] of Object.entries(workspaces)) {
          if (keep(machineId, workspaceId)) (next[machineId] ??= {})[workspaceId] = view;
          else pruned = true;
        }
      }
      if (pruned) change(next);
    },
    flush: () => (timer === undefined ? writing : (clearTimeout(timer), write())),
  };
}

/** What `stored` holds, view by view: a view that cannot be read is left out. */
function read(stored: string | null): Views {
  let value: unknown;
  try {
    value = stored === null ? null : JSON.parse(stored);
  } catch {
    return {};
  }
  if (!isRecord(value)) return {};
  const views: Record<string, Record<string, SavedView>> = {};
  for (const [machineId, workspaces] of Object.entries(value)) {
    if (!isRecord(workspaces)) continue;
    for (const [workspaceId, view] of Object.entries(workspaces)) {
      if (!isRecord(view) || !isRecord(view.zoom)) continue;
      const zoom = Object.fromEntries(
        Object.entries(view.zoom).filter(([, pane]) => typeof pane === "string"),
      ) as Record<string, string>;
      const tab = typeof view.tab === "string" ? view.tab : null;
      (views[machineId] ??= {})[workspaceId] = { tab, zoom };
    }
  }
  return views;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
