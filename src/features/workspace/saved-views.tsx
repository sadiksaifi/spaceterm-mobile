import Storage from "expo-sqlite/kv-store";
import {
  createContext,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { useMachines } from "@/shared/machines/client";

import { stillListed, type SavedView } from "./saved-view";
import { createSavedViews, type SavedViews } from "./saved-view-store";

const SavedViewsContext = createContext<SavedViews | null>(null);

/**
 * Supplies how each Workspace was left on this device, kept in its SQLite key-value storage. A
 * Workspace its Machine no longer lists, as after Kill Workspace, is forgotten.
 */
export function SavedViewsProvider({ children }: { children: ReactNode }) {
  const [views] = useState(() => createSavedViews(Storage));
  const snapshot = useMachines();
  useEffect(() => {
    if (!snapshot.starting)
      views.prune((machineId, workspaceId) => stillListed(snapshot, machineId, workspaceId));
  }, [snapshot, views]);
  return <SavedViewsContext value={views}>{children}</SavedViewsContext>;
}

export function useSavedViews(): SavedViews {
  const views = use(SavedViewsContext);
  if (views === null) throw new Error("useSavedViews needs a SavedViewsProvider");
  return views;
}

/** How the Workspace was left on this device, updated as it changes. */
export function useSavedView(machineId: string, workspaceId: string): SavedView {
  const views = useSavedViews();
  return useSyncExternalStore(views.subscribe, () => views.get(machineId, workspaceId));
}
