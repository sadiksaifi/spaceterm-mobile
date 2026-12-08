import type { MachinesSnapshot, Pane, Tab } from "@/shared/machines/model";

/**
 * What this device keeps about how a Workspace was left: the selected Tab, and the Pane each Tab
 * was zoomed into, by Tab.
 */
export type SavedView = {
  tab: string | null;
  zoom: Readonly<Record<string, string>>;
};

export const NO_SAVED_VIEW: SavedView = { tab: null, zoom: {} };

/** What a Workspace shows: a Tab, and the Pane it is zoomed into, if any. */
export type ShownView = { tab: Tab | null; pane: Pane | null };

/**
 * What a Workspace shows from what was `saved`, among the `visible` Tabs, those of the active
 * Worktree: the saved Tab, else the first. A Tab shows zoomed into its saved Pane while it is
 * listed and the Tab has another Pane beside it; a Tab of one Pane shows that Pane on its own.
 */
export function shownView(saved: SavedView, visible: readonly Tab[]): ShownView {
  const tab = visible.find((each) => each.id === saved.tab) ?? visible[0] ?? null;
  if (tab === null || tab.panes.length < 2) return { tab, pane: null };
  const zoomed = saved.zoom[tab.id];
  return { tab, pane: tab.panes.find((pane) => pane.id === zoomed) ?? null };
}

/**
 * `saved` with its Tab, or the Pane that Tab is zoomed into, replaced by its neighbor once it was
 * listed `before` and has gone `after`: the first after it in the order `before` listed that is
 * still listed, else the last before it. A closed Tab or Pane so gives way to the one beside it
 * rather than to the first Tab or to the canvas. The zooms of other Tabs are left to
 * `listedZooms`. Returns `saved` itself when nothing changes.
 */
export function followedView(
  saved: SavedView,
  before: readonly Tab[],
  after: readonly Tab[],
): SavedView {
  if (saved.tab === null) return saved;
  const tab = neighbor(saved.tab, before, after);
  const zoomed = saved.zoom[saved.tab];
  const was = before.find((each) => each.id === saved.tab)?.panes;
  const now = after.find((each) => each.id === saved.tab)?.panes;
  const pane =
    zoomed === undefined || was === undefined || now === undefined
      ? null
      : neighbor(zoomed, was, now);
  const zoom = pane === null || pane === zoomed ? saved.zoom : { ...saved.zoom, [saved.tab]: pane };
  return tab === saved.tab && zoom === saved.zoom ? saved : { tab, zoom };
}

/**
 * `id` while `after` lists it, else its neighbor among `after` in the order of `before`, or `id`
 * itself when `before` did not list it or nothing beside it is left.
 */
function neighbor(id: string, before: readonly { id: string }[], after: readonly { id: string }[]) {
  const listed = (each: { id: string }) => after.some((other) => other.id === each.id);
  if (after.some((each) => each.id === id)) return id;
  const at = before.findIndex((each) => each.id === id);
  if (at === -1) return id;
  const next = before.slice(at + 1).find(listed) ?? before.slice(0, at).findLast(listed);
  return next?.id ?? id;
}

/**
 * `saved` with what the Workspace showed, `shown`, and without what no longer exists among all of
 * its `tabs`: a Tab that has gone, or a zoom into a Tab or Pane that has gone. A Tab left with one
 * Pane loses its zoom too, so a later split shows its canvas. Returns `saved` itself when nothing
 * changes.
 */
export function settledView(saved: SavedView, shown: ShownView, tabs: readonly Tab[]): SavedView {
  const tab = shown.tab?.id ?? (tabs.some((each) => each.id === saved.tab) ? saved.tab : null);
  const { zoom } = listedZooms(saved, tabs);
  return tab === saved.tab && zoom === saved.zoom ? saved : { tab, zoom };
}

/**
 * `saved` without a zoom into a Tab or Pane that has gone among all of its Workspace's `tabs`, or
 * into a Tab left with one Pane. Returns `saved` itself when nothing changes.
 */
export function listedZooms(saved: SavedView, tabs: readonly Tab[]): SavedView {
  const zoom: Record<string, string> = {};
  for (const [tabId, paneId] of Object.entries(saved.zoom)) {
    const owner = tabs.find((each) => each.id === tabId);
    if (
      owner !== undefined &&
      owner.panes.length > 1 &&
      owner.panes.some(({ id }) => id === paneId)
    )
      zoom[tabId] = paneId;
  }
  return Object.keys(zoom).length === Object.keys(saved.zoom).length ? saved : { ...saved, zoom };
}

/** `saved` with `tab` zoomed into `pane`, or zoomed out with `null`. */
export function zoomed(saved: SavedView, tab: string, pane: string | null): SavedView {
  if ((saved.zoom[tab] ?? null) === pane) return saved;
  const zoom = { ...saved.zoom };
  if (pane === null) delete zoom[tab];
  else zoom[tab] = pane;
  return { ...saved, zoom };
}

/**
 * Whether the saved view of a Workspace still has a Workspace to show: its Machine is paired, and
 * a connected Machine still lists it. A Machine that is not connected may list it again.
 */
export function stillListed(
  { machines }: MachinesSnapshot,
  machineId: string,
  workspaceId: string,
): boolean {
  const machine = machines.find((each) => each.id === machineId);
  if (machine === undefined) return false;
  if (machine.connection !== "connected") return true;
  return machine.workspaces.some((workspace) => workspace.id === workspaceId);
}
