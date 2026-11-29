import type { WorkspaceRow } from "@/features/home/model";
import type { RowAlerts } from "@/features/home/row-alerts";
import type { Pane, Workspace } from "@/shared/machines/model";

import type { KillState } from "./use-tab-commands";

/**
 * Where Kill Workspace stands for `row`. `stale`: its alert is open, but the Machine has left or
 * the Workspace has changed since the alert showed it, so its answer would act on something the
 * person has not seen. The caller closes a stale alert, and a card swiped toward it comes back.
 */
export function killState(
  alerts: Pick<RowAlerts, "alert" | "underway" | "failure">,
  row: WorkspaceRow | null,
  connected: boolean,
): KillState | "stale" {
  if (row === null) return "none";
  const { alert } = alerts;
  if (alert?.kind === "kill" && alert.row.key === row.key) {
    return connected && sameToKill(row.workspace, alert.row.workspace) ? "asking" : "stale";
  }
  if (alerts.underway.get(row.key) === "kill") return "underway";
  if (alerts.failure?.command === "kill" && alerts.failure.row.key === row.key) return "refused";
  return "none";
}

/**
 * Whether Kill would end what its alert showed. A Tab that arrives or leaves also changes what
 * closing the last Tab means, so the Tabs count as well as the Machine's revision, which a Machine
 * without revisions leaves out.
 */
function sameToKill(now: Workspace, shown: Workspace): boolean {
  return (
    now.name === shown.name &&
    now.revision === shown.revision &&
    now.terminalSessions === shown.terminalSessions &&
    tabsOf(now) === tabsOf(shown)
  );
}

function tabsOf(workspace: Workspace): string {
  return workspace.tabs
    .map((tab) => `${tab.id}@${tab.revision ?? ""}:${tab.panes.map(paneOf).join(",")}`)
    .join("|");
}

function paneOf(pane: Pane): string {
  return `${pane.id}@${pane.revision ?? ""}`;
}
