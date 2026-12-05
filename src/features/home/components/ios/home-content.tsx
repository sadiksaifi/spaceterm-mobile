import { Host } from "@expo/ui";

import { RemovalAlertsView } from "@/features/workspace/components/ios/removal-alerts";
import type { LeftRemoval } from "@/features/workspace/left-removals";
import { useColors } from "@/shared/theme/colors";

import type { HomeActions } from "../../actions";
import type { HomeView } from "../../model";
import type { RowAlerts } from "../../row-alerts";
import { RowAlertsView } from "./row-alerts";
import { EmptyState } from "./states/empty-state";
import { WorkspaceList } from "./workspace-list";

/** The Workspace rows, or the state that takes their place. */
export function HomeContent({
  view,
  actions,
  alerts,
  removal,
}: {
  view: HomeView;
  actions: HomeActions;
  alerts: RowAlerts;
  /** Shows once the row alerts are closed. */
  removal: LeftRemoval;
}) {
  const colors = useColors();
  // Each refusal shows on the other alert from the one before it, which stays closed once closed.
  const free = alerts.alert === null && alerts.failure === null;
  const even = removal.order % 2 === 0;
  return (
    <Host style={{ flex: 1, backgroundColor: colors.groupedBackground }}>
      <RowAlertsView alerts={alerts}>
        <RemovalAlertsView removal={removal} machine="" active={free && even} retry={false}>
          <RemovalAlertsView removal={removal} machine="" active={free && !even} retry={false}>
            {view.kind === "workspaces" ? (
              <WorkspaceList
                rows={view.rows}
                searching={view.searching}
                onOpen={actions.onOpenWorkspace}
                handlers={alerts.handlers}
                underway={alerts.underway}
                onRefresh={actions.onRefresh}
              />
            ) : (
              <EmptyState view={view} actions={actions} />
            )}
          </RemovalAlertsView>
        </RemovalAlertsView>
      </RowAlertsView>
    </Host>
  );
}
