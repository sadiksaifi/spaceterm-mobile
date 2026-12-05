import collapseIcon from "@expo/material-symbols/keyboard_arrow_up.xml";
import expandIcon from "@expo/material-symbols/keyboard_arrow_down.xml";
import { Icon, LazyColumn, Text } from "@expo/ui/jetpack-compose";
import { fillMaxSize } from "@expo/ui/jetpack-compose/modifiers";

import { GroupedRow } from "@/shared/ui/android/grouped-row";
import { GROUPED_GAP } from "@/shared/ui/android/grouped";
import { Refreshable } from "@/shared/ui/android/refreshable";

import { rowCommands, type HomeActions } from "../../actions";
import { expandedGroups, useExpandedGroups } from "../../expanded-groups";
import type { GroupRow, ListItem } from "../../groups";
import type { WorkspaceRow } from "../../model";
import type { RowAlerts } from "../../row-alerts";
import { text } from "../../text";
import { WorkspaceRowView } from "./workspace-row";

/** A row's height at the default font scale, for rows not measured yet. */
const ROW_HEIGHT = 68;

/** One row of the list: a Workspace, inside a Group or not, or a Group's own row. */
type Entry =
  | { kind: "workspace"; row: WorkspaceRow; nested: boolean }
  | { kind: "group"; group: GroupRow; expanded: boolean };

/**
 * The Workspaces in one grouped card. A Group is a row of its own, whose arrow says whether a tap
 * shows its Workspaces under it, set in.
 */
export function WorkspaceList({
  items,
  onOpen,
  alerts,
  bottomPadding,
  onRefresh,
}: {
  items: readonly ListItem[];
  onOpen: HomeActions["onOpenWorkspace"];
  alerts: RowAlerts;
  bottomPadding: number;
  onRefresh: HomeActions["onRefresh"];
}) {
  const expanded = useExpandedGroups();
  const entries = items.flatMap((item): Entry[] => {
    if (item.kind === "workspace") return [{ kind: "workspace", row: item.row, nested: false }];
    const open = expanded.has(item.group.id);
    return [
      { kind: "group", group: item.group, expanded: open },
      ...(open
        ? item.group.rows.map((row): Entry => ({ kind: "workspace", row, nested: true }))
        : []),
    ];
  });
  return (
    <Refreshable onRefresh={onRefresh}>
      <LazyColumn
        verticalArrangement={{ spacedBy: GROUPED_GAP }}
        contentPadding={{ start: 16, end: 16, top: 16, bottom: bottomPadding }}
        modifiers={[fillMaxSize()]}
      >
        <LazyColumn.Items data={entries} keyExtractor={key} estimatedItemSize={ROW_HEIGHT}>
          {({ item, index }: { item: Entry; index: number }) => {
            const first = index === 0;
            const last = index === entries.length - 1;
            if (item.kind === "group") {
              const { group } = item;
              return (
                <GroupedRow
                  key={group.key}
                  first={first}
                  last={last}
                  headline={
                    <Text maxLines={1} overflow="ellipsis" style={{ typography: "titleMedium" }}>
                      {group.name}
                    </Text>
                  }
                  trailing={
                    <Icon
                      source={item.expanded ? collapseIcon : expandIcon}
                      contentDescription={item.expanded ? text.collapseGroup : text.expandGroup}
                    />
                  }
                  onClick={() => expandedGroups().set(group.id, !item.expanded)}
                />
              );
            }
            // The list reuses a row's slot for another Workspace; the key gives that one fresh
            // state, so a menu open on one row never moves to the next.
            return (
              <WorkspaceRowView
                key={item.row.key}
                row={item.row}
                nested={item.nested}
                first={first}
                last={last}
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

function key(entry: Entry): string {
  return entry.kind === "workspace" ? entry.row.key : entry.group.key;
}
