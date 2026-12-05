/** The device's key-value storage: read synchronously once, written asynchronously. */
export type GroupStorage = {
  getItemSync: (key: string) => string | null;
  setItem: (key: string, value: string) => Promise<void>;
};

/** The Workspace Groups shown expanded on this device, by id. A Group starts collapsed. */
export type ExpandedGroups = {
  /** The expanded Groups, the same set until it changes. */
  get: () => ReadonlySet<string>;
  subscribe: (listener: () => void) => () => void;
  set: (group: string, expanded: boolean) => void;
};

const KEY = "expanded-groups";

/**
 * The expanded Groups, read from `storage` once and kept in memory. A change shows at once and
 * goes to the disk after. A write that fails changes nothing on screen, and a set that could not
 * be read is never written over.
 */
export function createExpandedGroups(storage: GroupStorage): ExpandedGroups {
  let readable = true;
  let stored: string | null = null;
  try {
    stored = storage.getItemSync(KEY);
  } catch {
    readable = false;
  }
  let expanded: ReadonlySet<string> = read(stored);
  const listeners = new Set<() => void>();
  let writing: Promise<void> = Promise.resolve();

  return {
    get: () => expanded,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (group, open) => {
      if (expanded.has(group) === open) return;
      const next = new Set(expanded);
      if (open) next.add(group);
      else next.delete(group);
      expanded = next;
      for (const listener of listeners) listener();
      if (!readable) return;
      const value = JSON.stringify([...next]);
      writing = writing.then(() => storage.setItem(KEY, value)).catch(() => {});
    },
  };
}

function read(stored: string | null): ReadonlySet<string> {
  try {
    const value: unknown = stored === null ? [] : JSON.parse(stored);
    return new Set(
      Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [],
    );
  } catch {
    return new Set();
  }
}
