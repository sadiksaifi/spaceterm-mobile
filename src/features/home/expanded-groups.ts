import Storage from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";

import { createExpandedGroups, type ExpandedGroups } from "./expanded-groups-store";

let shared: ExpandedGroups | undefined;

/** The expanded Groups, which Home and the Workspaces sheet share, read on first use. */
export function expandedGroups(): ExpandedGroups {
  shared ??= createExpandedGroups(Storage);
  return shared;
}

/** The Workspace Groups shown expanded on this device, updated as they change. */
export function useExpandedGroups(): ReadonlySet<string> {
  const groups = expandedGroups();
  return useSyncExternalStore(groups.subscribe, groups.get);
}
