import { DisclosureGroup, List, Section, Text } from "@expo/ui/swift-ui";
import {
  font,
  lineLimit,
  listStyle,
  refreshable,
  scrollDismissesKeyboard,
} from "@expo/ui/swift-ui/modifiers";

import { rowCommands, type HomeActions, type RowCommand, type RowHandlers } from "../../actions";
import { expandedGroups, useExpandedGroups } from "../../expanded-groups";
import type { ListItem } from "../../groups";
import type { WorkspaceRow } from "../../model";
import { WorkspaceRowView } from "./workspace-row";

/**
 * The Workspaces, with each Group as a row of its own that the system's disclosure expands to
 * show its Workspaces under it.
 */
export function WorkspaceList({
  items,
  onOpen,
  handlers,
  underway,
  onRefresh,
}: {
  items: readonly ListItem[];
  onOpen: HomeActions["onOpenWorkspace"];
  handlers: RowHandlers;
  /** The command under way on each row, by row key. */
  underway: ReadonlyMap<string, RowCommand>;
  onRefresh: HomeActions["onRefresh"];
}) {
  const expanded = useExpandedGroups();
  const row = (item: WorkspaceRow) => (
    <WorkspaceRowView
      key={item.key}
      row={item}
      commands={rowCommands(item, handlers, underway.get(item.key) ?? null)}
      onOpen={onOpen}
    />
  );
  return (
    <List
      modifiers={[
        listStyle("insetGrouped"),
        scrollDismissesKeyboard("interactively"),
        ...(onRefresh === undefined ? [] : [refreshable(onRefresh)]),
      ]}
    >
      <Section>
        <List.ForEach data={items} keyExtractor={key}>
          {({ item }: { item: ListItem }) =>
            item.kind === "workspace" ? (
              row(item.row)
            ) : (
              <DisclosureGroup
                isExpanded={expanded.has(item.group.id)}
                onIsExpandedChange={(open) => expandedGroups().set(item.group.id, open)}
              >
                <DisclosureGroup.Label>
                  <Text modifiers={[font({ textStyle: "headline" }), lineLimit(1)]}>
                    {item.group.name}
                  </Text>
                </DisclosureGroup.Label>
                {item.group.rows.map(row)}
              </DisclosureGroup>
            )
          }
        </List.ForEach>
      </Section>
    </List>
  );
}

function key(item: ListItem): string {
  return item.kind === "workspace" ? item.row.key : item.group.key;
}
