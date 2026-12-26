import { List, Section } from "@expo/ui/swift-ui";
import {
  listSectionMargins,
  listStyle,
  refreshable,
  scrollDismissesKeyboard,
} from "@expo/ui/swift-ui/modifiers";

import { rowCommands, type HomeActions, type RowCommand, type RowHandlers } from "../../actions";
import type { WorkspaceRow } from "../../model";
import { WorkspaceRowView } from "./workspace-row";

/** The Workspaces in one list. */
export function WorkspaceList({
  rows,
  onOpen,
  handlers,
  underway,
  onRefresh,
}: {
  rows: readonly WorkspaceRow[];
  onOpen: HomeActions["onOpenWorkspace"];
  handlers: RowHandlers;
  /** The command under way on each row, by row key. */
  underway: ReadonlyMap<string, RowCommand>;
  onRefresh: HomeActions["onRefresh"];
}) {
  return (
    <List
      modifiers={[
        listStyle("insetGrouped"),
        scrollDismissesKeyboard("interactively"),
        ...(onRefresh === undefined ? [] : [refreshable(onRefresh)]),
      ]}
    >
      {/* The list's own top margin is made for a small title, and leaves a gap under a large one. */}
      <Section modifiers={[listSectionMargins({ edges: "top", length: 8 })]}>
        {rows.map((row) => (
          <WorkspaceRowView
            key={row.key}
            row={row}
            commands={rowCommands(row, handlers, underway.get(row.key) ?? null)}
            onOpen={onOpen}
          />
        ))}
      </Section>
    </List>
  );
}
