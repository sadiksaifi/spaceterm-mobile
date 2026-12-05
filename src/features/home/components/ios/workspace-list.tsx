import { DisclosureGroup, List, Section, Text, VStack } from "@expo/ui/swift-ui";
import {
  font,
  lineLimit,
  listStyle,
  refreshable,
  scrollDismissesKeyboard,
} from "@expo/ui/swift-ui/modifiers";

import { secondary } from "@/shared/ui/ios/modifiers";

import { rowCommands, type HomeActions, type RowCommand, type RowHandlers } from "../../actions";
import { useCollapsedGroups } from "../../collapsed-groups";
import { listEntries } from "../../groups";
import type { WorkspaceRow } from "../../model";
import { text } from "../../text";
import { WorkspaceRowView } from "./workspace-row";

/**
 * The Workspaces in one list. A Group is a disclosure row in place of its first member, with its
 * members indented under it; collapsing one is remembered on this device. Search lists the
 * matches on their own.
 */
export function WorkspaceList({
  rows,
  searching,
  onOpen,
  handlers,
  underway,
  onRefresh,
}: {
  rows: readonly WorkspaceRow[];
  /** The rows are search results. */
  searching: boolean;
  onOpen: HomeActions["onOpenWorkspace"];
  handlers: RowHandlers;
  /** The command under way on each row, by row key. */
  underway: ReadonlyMap<string, RowCommand>;
  onRefresh: HomeActions["onRefresh"];
}) {
  const { collapsed, setCollapsed } = useCollapsedGroups();
  const rowView = (row: WorkspaceRow) => (
    <WorkspaceRowView
      key={row.key}
      row={row}
      commands={rowCommands(row, handlers, underway.get(row.key) ?? null)}
      onOpen={onOpen}
    />
  );
  const entries = searching
    ? rows.map((row) => ({ kind: "workspace" as const, row }))
    : listEntries(rows);
  return (
    <List
      modifiers={[
        listStyle("insetGrouped"),
        scrollDismissesKeyboard("interactively"),
        ...(onRefresh === undefined ? [] : [refreshable(onRefresh)]),
      ]}
    >
      <Section>
        {entries.map((entry) =>
          entry.kind === "workspace" ? (
            rowView(entry.row)
          ) : (
            <DisclosureGroup
              key={`group/${entry.id}`}
              isExpanded={!collapsed.has(entry.id)}
              onIsExpandedChange={(expanded) => setCollapsed(entry.id, !expanded)}
            >
              <DisclosureGroup.Label>
                <GroupLabel name={entry.name} members={entry.rows.length} />
              </DisclosureGroup.Label>
              {entry.rows.map(rowView)}
            </DisclosureGroup>
          ),
        )}
      </Section>
    </List>
  );
}

/** A Group's name over how many Workspaces it holds, in the type of a Workspace row. */
export function GroupLabel({ name, members }: { name: string; members: number }) {
  return (
    <VStack alignment="leading" spacing={2}>
      <Text modifiers={[font({ textStyle: "headline" }), lineLimit(1)]}>{name}</Text>
      <Text modifiers={[font({ textStyle: "subheadline" }), secondary, lineLimit(1)]}>
        {text.members(members)}
      </Text>
    </VStack>
  );
}
