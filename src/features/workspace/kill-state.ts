import type { WorkspaceRow } from "@/features/home/model";
import type { RowAlert, RowAlerts } from "@/features/home/row-alerts";
import type { Pane, Tab, Workspace } from "@/shared/machines/model";

import type { KillState } from "./use-tab-commands";

/**
 * Whether `alert` is a Kill Workspace alert whose answer would act on something the person has not
 * seen: its Workspace, looked up in `rows` whichever Workspace the screen shows, is gone, its
 * Machine is not connected, or what Kill would end has changed. The caller closes a stale alert.
 */
export function staleKill(alert: RowAlert | null, rows: readonly WorkspaceRow[]): boolean {
  if (alert?.kind !== "kill") return false;
  const target = rows.find((row) => row.key === alert.row.key);
  return (
    target === undefined ||
    target.connection !== "connected" ||
    !sameToKill(target.workspace, alert.row.workspace)
  );
}

/**
 * Where Kill Workspace stands for `row`. A `stale` alert is closing, so it does not count as
 * asking, and a card swiped toward it comes back.
 */
export function killState(
  alerts: Pick<RowAlerts, "alert" | "underway" | "failure">,
  row: WorkspaceRow | null,
  stale: boolean,
): KillState {
  if (row === null) return "none";
  const { alert } = alerts;
  if (alert?.kind === "kill" && alert.row.key === row.key) return stale ? "none" : "asking";
  if (alerts.underway.get(row.key) === "kill") return "underway";
  if (alerts.failure?.command === "kill" && alerts.failure.row.key === row.key) return "refused";
  return "none";
}

/**
 * Whether Kill would end what its alert showed: the same Workspace name, Terminal Session count,
 * and Tabs and Panes at the same revisions, in any order. A Tab that arrives or leaves also
 * changes what closing the last Tab means. Order is left out, so a Tab moved on another device
 * keeps the alert open.
 */
function sameToKill(now: Workspace, shown: Workspace): boolean {
  return (
    now.name === shown.name &&
    now.terminalSessions === shown.terminalSessions &&
    tabsOf(now) === tabsOf(shown)
  );
}

function tabsOf(workspace: Workspace): string {
  return workspace.tabs.map(tabOf).sort().join("|");
}

function tabOf(tab: Tab): string {
  return `${tab.id}@${tab.revision ?? ""}:${tab.panes.map(paneOf).sort().join(",")}`;
}

function paneOf(pane: Pane): string {
  return `${pane.id}@${pane.revision ?? ""}`;
}
