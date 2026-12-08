import Storage from "expo-sqlite/kv-store";
import {
  createContext,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { useMachineClient, useMachines } from "@/shared/machines/client";
import type { MachinesSnapshot, Tab } from "@/shared/machines/model";

import { pruneCommands } from "./command-store";
import { pruneGridStates } from "./grid-store";
import { followedView, listedZooms, stillListed, type SavedView } from "./saved-view";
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
 *
 * A Workspace's saved Tab, or the Pane that Tab is zoomed into, that a connected Machine stops
 * listing gives way to its neighbor in the Machine's last list, as each list arrives and before
 * anything renders it, whether the Workspace shows or not.
 */
export function SavedViewsProvider({ children }: { children: ReactNode }) {
  const [views] = useState(() => createSavedViews(Storage));
  const client = useMachineClient();
  const snapshot = useMachines();
  useEffect(() => {
    let listed = connectedTabs(client.getSnapshot(), new Map());
    return client.subscribe(() => {
      const before = listed;
      listed = connectedTabs(client.getSnapshot(), before);
      for (const [key, tabs] of listed) {
        const was = before.get(key);
        if (was === undefined || was === tabs) continue;
        const [machineId, workspaceId] = JSON.parse(key) as [string, string];
        views.update(machineId, workspaceId, (saved) => followedView(saved, was, tabs));
      }
    });
  }, [client, views]);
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

/**
 * The Tabs of every Workspace by `[machineId, workspaceId]` as JSON: as a connected Machine lists
 * them, else as `last` had them while its Machine was connected.
 */
function connectedTabs(
  { machines }: MachinesSnapshot,
  last: ReadonlyMap<string, readonly Tab[]>,
): Map<string, readonly Tab[]> {
  const connected = new Set<string>();
  const tabs = new Map<string, readonly Tab[]>();
  for (const machine of machines) {
    if (machine.connection !== "connected") continue;
    connected.add(machine.id);
    for (const workspace of machine.workspaces)
      tabs.set(JSON.stringify([machine.id, workspace.id]), workspace.tabs);
  }
  for (const [key, kept] of last) {
    const [machineId] = JSON.parse(key) as [string, string];
    if (!connected.has(machineId) && machines.some((each) => each.id === machineId))
      tabs.set(key, kept);
  }
  return tabs;
}
