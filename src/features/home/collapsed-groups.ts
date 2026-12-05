import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";

/** The device's key-value storage: read synchronously once, written asynchronously. */
type GroupStorage = {
  getItemSync: (key: string) => string | null;
  setItem: (key: string, value: string) => Promise<void>;
};

type CollapsedGroups = {
  getSnapshot: () => ReadonlySet<string>;
  subscribe: (listener: () => void) => () => void;
  set: (group: string, collapsed: boolean) => void;
};

const KEY = "collapsed-groups";

/**
 * The Groups collapsed on this device, by id, read from `storage` once. A change shows at once and
 * goes to the disk after; a list that could not be read is never written over.
 */
function createCollapsedGroups(storage: GroupStorage): CollapsedGroups {
  let readable = true;
  let collapsed: ReadonlySet<string> = new Set();
  try {
    const stored: unknown = JSON.parse(storage.getItemSync(KEY) ?? "[]");
    if (Array.isArray(stored)) {
      collapsed = new Set(stored.filter((each): each is string => typeof each === "string"));
    }
  } catch {
    readable = false;
  }
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => collapsed,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (group, on) => {
      if (collapsed.has(group) === on) return;
      const next = new Set(collapsed);
      if (on) next.add(group);
      else next.delete(group);
      collapsed = next;
      for (const listener of listeners) listener();
      if (readable) void storage.setItem(KEY, JSON.stringify([...next])).catch(() => {});
    },
  };
}

let shared: CollapsedGroups | null = null;

/** The Groups collapsed on this device, and a way to collapse or expand one. */
export function useCollapsedGroups(): {
  collapsed: ReadonlySet<string>;
  setCollapsed: (group: string, collapsed: boolean) => void;
} {
  shared ??= createCollapsedGroups(Storage);
  const collapsed = useSyncExternalStore(shared.subscribe, shared.getSnapshot);
  return { collapsed, setCollapsed: shared.set };
}
