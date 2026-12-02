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

import { pruneCommands } from "./command-store";
import { pruneGridStates } from "./grid-store";
import { listedZooms, stillListed, type SavedView } from "./saved-view";
import { createSavedViews, type SavedViews } from "./saved-view-store";
import { pruneScreens } from "./use-pane-previews";

const SavedViewsContext = createContext<SavedViews | null>(null);

/**
 * Supplies how each Workspace was left on this device, kept in its SQLite key-value storage. A
 * Workspace its Machine no longer lists, as after Kill Workspace, is forgotten. So is a zoom a
 * connected Machine's list no longer allows, in every Workspace, shown or not, so a Workspace
 * shown again does not zoom into a Tab that had one Pane meanwhile. The Workspace's commands kept
 * above its screen, its grid state, and the Panes' last screens, let go of what the list settles
 * too.
 */
export function SavedViewsProvider({ children }: { children: ReactNode }) {
  const [views] = useState(() => createSavedViews(Storage));
  const snapshot = useMachines();
  useEffect(() => {
    if (snapshot.starting) return;
    views.prune((machineId, workspaceId) => stillListed(snapshot, machineId, workspaceId));
    for (const machine of snapshot.machines) {
      if (machine.connection !== "connected") continue;
      for (const workspace of machine.workspaces)
        views.update(machine.id, workspace.id, (saved) => listedZooms(saved, workspace.tabs));
    }
    pruneCommands(snapshot);
    pruneGridStates(snapshot);
    pruneScreens(snapshot);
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
