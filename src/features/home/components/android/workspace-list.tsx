import { LazyColumn } from "@expo/ui/jetpack-compose";
import { fillMaxSize } from "@expo/ui/jetpack-compose/modifiers";

import { GROUPED_GAP } from "@/shared/ui/android/grouped";
import { Refreshable } from "@/shared/ui/android/refreshable";

import { rowCommands, type HomeActions } from "../../actions";
import { useCollapsedGroups } from "../../collapsed-groups";
import { listEntries, type GroupEntry } from "../../groups";
import type { WorkspaceRow } from "../../model";
import type { RowAlerts } from "../../row-alerts";
import { GroupRowView } from "./group-row";
import { WorkspaceRowView } from "./workspace-row";

/** A row's height at the default font scale, for rows not measured yet. */
const ROW_HEIGHT = 68;

/** One segment of the list: a Workspace, set in under its Group when `indented`, or a Group. */
type Line =
  | { kind: "workspace"; key: string; row: WorkspaceRow; indented: boolean }
  | { kind: "group"; key: string; group: GroupEntry; expanded: boolean };

/**
 * The Workspaces as one segmented list. A Group is a segment in place of its first member, with
 * its members set in under it while it is expanded; collapsing one is remembered on this device.
 * Search lists the matches on their own.
 */
export function WorkspaceList({
  rows,
  searching,
  onOpen,
  alerts,
  bottomPadding,
  onRefresh,
}: {
  rows: readonly WorkspaceRow[];
  /** The rows are search results. */
  searching: boolean;
  onOpen: HomeActions["onOpenWorkspace"];
  alerts: RowAlerts;
  bottomPadding: number;
  onRefresh: HomeActions["onRefresh"];
}) {
  const { collapsed, setCollapsed } = useCollapsedGroups();
  const lines: Line[] = searching
    ? rows.map((row) => ({ kind: "workspace", key: row.key, row, indented: false }))
    : listEntries(rows).flatMap((entry): Line[] => {
        if (entry.kind === "workspace") {
          return [{ kind: "workspace", key: entry.row.key, row: entry.row, indented: false }];
        }
        const expanded = !collapsed.has(entry.id);
        const group: Line = { kind: "group", key: `group/${entry.id}`, group: entry, expanded };
        if (!expanded) return [group];
        return [
          group,
          ...entry.rows.map((row): Line => ({
            kind: "workspace",
            key: row.key,
            row,
            indented: true,
          })),
        ];
      });
  return (
    <Refreshable onRefresh={onRefresh}>
      <LazyColumn
        verticalArrangement={{ spacedBy: GROUPED_GAP }}
        contentPadding={{ start: 16, end: 16, top: 16, bottom: bottomPadding }}
        modifiers={[fillMaxSize()]}
      >
        <LazyColumn.Items
          data={lines}
          keyExtractor={(line) => line.key}
          estimatedItemSize={ROW_HEIGHT}
        >
          {({ item, index }: { item: Line; index: number }) => {
            const first = index === 0;
            const last = index === lines.length - 1;
            // The list reuses a row's slot for another Workspace; the key gives that one fresh
            // state, so a menu open on one row never moves to the next.
            return item.kind === "group" ? (
              <GroupRowView
                key={item.key}
                name={item.group.name}
                members={item.group.rows.length}
                expanded={item.expanded}
                first={first}
                last={last}
                onToggle={() => setCollapsed(item.group.id, item.expanded)}
              />
            ) : (
              <WorkspaceRowView
                key={item.key}
                row={item.row}
                first={first}
                last={last}
                indented={item.indented}
                commands={rowCommands(
                  item.row,
                  alerts.handlers,
                  alerts.underway.get(item.row.key) ?? null,
                )}
                closedAlerts={alerts.closed}
                onOpen={onOpen}
              />
            );
          }}
        </LazyColumn.Items>
      </LazyColumn>
    </Refreshable>
  );
}
