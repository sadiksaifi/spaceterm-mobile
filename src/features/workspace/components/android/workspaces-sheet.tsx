import branchIcon from "@expo/material-symbols/account_tree.xml";
import addIcon from "@expo/material-symbols/add.xml";
import checkIcon from "@expo/material-symbols/check.xml";
import offlineIcon from "@expo/material-symbols/cloud_off.xml";
import deleteIcon from "@expo/material-symbols/delete.xml";
import collapseIcon from "@expo/material-symbols/keyboard_arrow_up.xml";
import expandIcon from "@expo/material-symbols/keyboard_arrow_down.xml";
import {
  Box,
  Column,
  DropdownMenu,
  DropdownMenuItem,
  FilledIconButton,
  HorizontalDivider,
  Icon,
  ModalBottomSheet,
  Row,
  Surface,
  Text,
  useMaterialColors,
} from "@expo/ui/jetpack-compose";
import {
  alpha,
  background,
  clickable,
  clip,
  combinedClickable,
  defaultMinSize,
  fillMaxSize,
  fillMaxWidth,
  imePadding,
  padding,
  Shapes,
  size,
  verticalScroll,
  weight,
} from "@expo/ui/jetpack-compose/modifiers";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ColorValue } from "react-native";

import { rowCommands, type Control } from "@/features/home/actions";
import { useCollapsedGroups } from "@/features/home/collapsed-groups";
import { listedRows, listEntries, type ListEntry } from "@/features/home/groups";
import type { WorkspaceRow } from "@/features/home/model";
import { text as homeText } from "@/features/home/text";
import { SearchBar, type SearchBarRef } from "@/modules/search-bar";
import { SwipeRow } from "@/modules/swipe-row";
import { connectionStateText } from "@/shared/machines/text";
import { useColors } from "@/shared/theme/colors";

import { useWorkspace } from "../../session";
import { text } from "../../text";
import { rowDetail, type WorktreeMenu } from "../../worktree-menu";

/** Below the content; the sheet keeps clear of the navigation bar itself. */
const SHEET_BOTTOM = 16;
const FIELD_HEIGHT = 56;
const UNAVAILABLE = 0.38;
const ROW_CORNER = 16;
const ROW_HEIGHT = 64;
const MENU_CORNER = 16;
const MENU_ELEVATION = 3;
const MENU_WIDTH = 196;
/** Where a Group member's text starts, set in from a row's 16. */
const MEMBER_INSET = 32;

/** How long the Workspace stands before its sheet is put together, closed: see `WorkspacesSheet`. */
const WARM_AFTER = 1200;
/** How long a sheet that has left the screen keeps what it showed, for one asked for again at once. */
const FRESH_AFTER = 800;

/**
 * Search and New Workspace, then the Workspaces Home lists, with the one on screen filled and
 * checked. Picking a Workspace closes the sheet on it. Touch and hold a row for its menu, whose
 * Worktree item opens the row's Worktrees in its place.
 *
 * The sheet stays mounted, closed, between the times it is up. Put together only as it is asked
 * for, its window and its rows take some hundred milliseconds before the sheet first moves. It is
 * first mounted a moment after the Workspace, away from the Workspace's own way in, or as it is
 * first asked for.
 */
export function WorkspacesSheet({
  open,
  onClose,
  snackbar,
}: {
  open: boolean;
  onClose: () => void;
  /** The screen's snackbar, which shows here while the sheet covers the screen. */
  snackbar: ReactNode;
}) {
  const session = useWorkspace();
  const material = useMaterialColors();
  const [warm, setWarm] = useState(open);
  if (open && !warm) setWarm(true);
  useEffect(() => {
    if (warm) return;
    const timer = setTimeout(() => setWarm(true), WARM_AFTER);
    return () => clearTimeout(timer);
  }, [warm]);

  const search = useRef<SearchBarRef>(null);
  const [searching, setSearching] = useState(false);
  // Where the native sheet is told to be, the count of the times it was told, and of the times it
  // was told to come up. Two of them can reach the sheet as one: the count tells it of each, and
  // names the close it answers.
  const [told, setTold] = useState({ up: open, asked: 0, opened: 0 });
  const tell = (up: boolean) =>
    setTold((was) =>
      was.up === up ? was : { up, asked: was.asked + 1, opened: up ? was.opened + 1 : was.opened },
    );
  if (open && !told.up) tell(true);

  const gone = useEffectEvent(() => session.sheetGone());
  // Whether the sheet is on its way down, or down and yet to say so. Asked for again meanwhile,
  // it comes back up, as a sheet that went and was opened again.
  const down = useRef(false);
  // Whether the sheet was up since its content last started over.
  const used = useRef(false);
  // The person took the sheet down, by Back, a drag or a tap outside, which the system says once
  // it is down.
  const dismissed = () => {
    down.current = true;
    tell(false);
    onClose();
  };
  // The full-screen search is a window over the sheet, which would stay up, keyboard and all, as
  // the sheet slides away under it. It closes at once first. The picture cover() leaves fills the
  // sheet's window, which does not move as the sheet slides, so it goes too.
  const closeSearch = useEffectEvent(async () => {
    if (!searching) return;
    await search.current?.cover();
    await search.current?.uncover();
  });
  useEffect(() => {
    if (open) {
      used.current = true;
      if (!down.current) return;
      down.current = false;
      gone();
      return;
    }
    if (!told.up) return;
    down.current = true;
    let stopped = false;
    void closeSearch().then(() => {
      if (!stopped) tell(false);
    });
    return () => {
      stopped = true;
    };
  }, [open, told.up]);
  // Once the native sheet has left the screen, it takes a switch to another Workspace again: the
  // first one asked of it ran as it started down.
  // The close the native sheet last said it has left the screen for.
  const [left, setLeft] = useState(-1);
  const hidden = (asked: number) => {
    if (asked !== told.asked) return;
    setLeft(asked);
    if (!down.current) return;
    down.current = false;
    gone();
  };

  // A sheet that was up starts over a moment after it has left the screen: its search, its scroll
  // and its rows as swiped. Not at once, when the screen it uncovers is on its own way in, and
  // not from the close asked of it, which a slow slide would outlast, starting over in sight.
  const [fresh, setFresh] = useState(0);
  const away = !told.up && left === told.asked;
  useEffect(() => {
    if (!away) return;
    const timer = setTimeout(() => {
      if (!used.current) return;
      used.current = false;
      setSearching(false);
      setFresh((count) => count + 1);
    }, FRESH_AFTER);
    return () => clearTimeout(timer);
  }, [away]);

  if (!warm) return null;
  return (
    <ModalBottomSheet
      open={told.up}
      asked={told.asked}
      onHidden={hidden}
      onDismissRequest={dismissed}
      // A sheet on its way down takes no Back, drag or tap outside.
      sheetGesturesEnabled={open}
      properties={{ shouldDismissOnBackPress: open, shouldDismissOnClickOutside: open }}
      containerColor={material.surfaceContainerLow}
      skipPartiallyExpanded
      // The only keyboard is the full-screen search's. Material would grow the sheet under it and
      // learn it closed only after it slid away, so the search would collapse to a raised bar.
      keyboardInsets={false}
    >
      <SheetContent
        key={fresh}
        opened={told.opened}
        search={search}
        searching={searching}
        onSearching={setSearching}
        onClose={onClose}
        snackbar={snackbar}
      />
    </ModalBottomSheet>
  );
}

function SheetContent({
  opened,
  search,
  searching,
  onSearching,
  onClose,
  snackbar,
}: {
  /** Counts the times the sheet was told to come up. */
  opened: number;
  search: RefObject<SearchBarRef | null>;
  searching: boolean;
  onSearching: (searching: boolean) => void;
  /** A row or a button closes the sheet, which is still up. */
  onClose: () => void;
  snackbar: ReactNode;
}) {
  const session = useWorkspace();
  const { rows, alerts, onNewWorkspace } = session;
  const selected = session.row.key;
  const material = useMaterialColors();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  // Search lists the matches on their own, out of their Groups.
  const shown: readonly ListEntry[] = rows
    .filter((row) => row.workspace.name.toLocaleLowerCase().includes(needle))
    .map((row) => ({ kind: "workspace", row }));
  // The full-screen search's results are all a row can be picked from while it is open.
  useEffect(() => session.listedAs(listedRows(searching ? shown : listEntries(rows))));
  const { collapsed, setCollapsed } = useCollapsedGroups();
  // The Groups opened or closed while the sheet is up, over the Group of the Workspace on screen
  // as it came up, which stays open as the sheet slides down for a switch. The content outlives a
  // quick close, so a sheet opened again starts over.
  const currentGroup = session.row.workspace.group?.id;
  const [toggled, setToggled] = useState({
    opened,
    current: currentGroup,
    groups: new Map<string, boolean>(),
  });
  if (toggled.opened !== opened) setToggled({ opened, current: currentGroup, groups: new Map() });
  const { groups } = toggled;
  const expanded = (group: string) =>
    groups.get(group) ?? (group === toggled.current || !collapsed.has(group));
  const sheetRow = (row: WorkspaceRow, rest: ColorValue, indented = false) => (
    <SheetRow
      key={row.key}
      row={row}
      checked={row.key === selected}
      rest={rest}
      indented={indented}
      commands={rowCommands(row, alerts.handlers, alerts.underway.get(row.key) ?? null)}
      detail={rowDetail(row)}
      worktrees={session.worktreeMenu(row)}
      closedAlerts={alerts.closed}
      onMenu={onClose}
      onPick={() => {
        onClose();
        session.switchTo(row);
      }}
    />
  );
  const list = (
    entries: readonly ListEntry[],
    rest: ColorValue,
    inset: ReturnType<typeof padding> | undefined,
  ) => (
    <Column
      verticalArrangement={{ spacedBy: 2 }}
      modifiers={[fillMaxWidth(), verticalScroll(), ...(inset ? [inset] : [])]}
    >
      {entries.flatMap((entry) => {
        if (entry.kind === "workspace") return [sheetRow(entry.row, rest)];
        const open = expanded(entry.id);
        return [
          <SheetGroupRow
            key={`group/${entry.id}`}
            name={entry.name}
            members={entry.rows.length}
            expanded={open}
            rest={rest}
            onToggle={() => {
              setToggled({ ...toggled, groups: new Map(groups).set(entry.id, !open) });
              setCollapsed(entry.id, open);
            }}
          />,
          ...(open ? entry.rows.map((row) => sheetRow(row, rest, true)) : []),
        ];
      })}
    </Column>
  );

  return (
    <Box modifiers={[fillMaxWidth()]}>
      <Column modifiers={[fillMaxWidth(), padding(16, 0, 16, SHEET_BOTTOM)]}>
        <Row
          verticalAlignment="center"
          horizontalArrangement={{ spacedBy: 8 }}
          modifiers={[fillMaxWidth(), padding(0, 0, 0, 12)]}
        >
          {/* Material's search: the pill opens a full-screen search of the Workspaces. */}
          <SearchBar
            ref={search}
            onQueryChange={setQuery}
            onExpandedChange={onSearching}
            backLabel={text.back}
            clearLabel={text.clearText}
            modifiers={[weight(1)]}
          >
            <SearchBar.Placeholder>
              <Text>{text.searchWorkspaces}</Text>
            </SearchBar.Placeholder>
            <SearchBar.Results>
              {/* Results sit above the keyboard. */}
              <Box modifiers={[fillMaxSize(), imePadding()]}>
                {list(shown, material.surface, padding(16, 8, 16, SHEET_BOTTOM))}
                {searching && snackbar}
              </Box>
            </SearchBar.Results>
          </SearchBar>
          {/* An icon button, not a floating action button, so an unavailable one is disabled
              for TalkBack too. Primary, so it stands apart from the selected row. */}
          <FilledIconButton
            enabled={!!onNewWorkspace}
            onClick={() => {
              if (!onNewWorkspace) return;
              onClose();
              onNewWorkspace();
            }}
            colors={{
              containerColor: material.primary,
              contentColor: material.onPrimary,
              disabledContainerColor: material.primary,
              disabledContentColor: material.onPrimary,
            }}
            modifiers={[
              size(FIELD_HEIGHT, FIELD_HEIGHT),
              ...(onNewWorkspace ? [] : [alpha(UNAVAILABLE)]),
            ]}
          >
            <Icon source={addIcon} contentDescription={text.newWorkspace} />
          </FilledIconButton>
        </Row>
        {list(listEntries(rows), material.surfaceContainerLow, undefined)}
      </Column>
      {!searching && snackbar}
    </Box>
  );
}

/** A Group's name over how many Workspaces it holds, with the icon that expands or collapses it. */
function SheetGroupRow({
  name,
  members,
  expanded,
  rest,
  onToggle,
}: {
  name: string;
  members: number;
  expanded: boolean;
  rest: ColorValue;
  onToggle: () => void;
}) {
  const colors = useColors();
  return (
    <Surface
      color={rest}
      contentColor={colors.text}
      modifiers={[fillMaxWidth(), clip(Shapes.RoundedCorner(ROW_CORNER)), clickable(onToggle)]}
    >
      <Row
        verticalAlignment="center"
        horizontalArrangement={{ spacedBy: 12 }}
        modifiers={[
          fillMaxWidth(),
          defaultMinSize({ minHeight: ROW_HEIGHT }),
          padding(16, 8, 16, 8),
        ]}
      >
        <Column modifiers={[weight(1)]}>
          <Text maxLines={1} overflow="ellipsis" style={{ typography: "bodyLarge" }}>
            {name}
          </Text>
          <Text
            maxLines={1}
            overflow="ellipsis"
            style={{ typography: "bodyMedium" }}
            color={colors.secondaryText}
          >
            {homeText.members(members)}
          </Text>
        </Column>
        <Icon
          source={expanded ? collapseIcon : expandIcon}
          tint={colors.secondaryText}
          contentDescription={expanded ? homeText.collapse : homeText.expand}
        />
      </Row>
    </Surface>
  );
}

/**
 * The Workspace's name with its Machine at the end, over its Worktree's branch or its directory,
 * and the Machine's state while it is not connected.
 */
function SheetRow({
  row,
  checked,
  rest,
  indented,
  commands,
  detail,
  worktrees,
  closedAlerts,
  onMenu,
  onPick,
}: {
  row: WorkspaceRow;
  checked: boolean;
  /** The color behind the list, opaque, so the swipe's background shows only as the row moves. */
  rest: ColorValue;
  /** A member of a Group, set in under it. */
  indented: boolean;
  commands: ReturnType<typeof rowCommands>;
  detail: ReturnType<typeof rowDetail>;
  worktrees: WorktreeMenu | null;
  closedAlerts: number;
  /** A menu action that leaves the sheet, as changing Workspace does. */
  onMenu: () => void;
  onPick: () => void;
}) {
  const material = useMaterialColors();
  const colors = useColors();
  const [held, setHeld] = useState(false);
  const { connection } = row;
  const second =
    connection === "connected"
      ? detail.text
      : `${detail.text} · ${connectionStateText(connection)}`;
  const close = () => setHeld(false);
  const item = (label: string, { onPress }: Control, { leaves = false } = {}) => (
    <DropdownMenuItem
      key={label}
      enabled={!!onPress}
      modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
      onClick={() => {
        close();
        if (leaves && !checked) onMenu();
        onPress?.();
      }}
    >
      <DropdownMenuItem.Text>
        <Text>{label}</Text>
      </DropdownMenuItem.Text>
    </DropdownMenuItem>
  );
  const fill = checked ? material.primaryContainer : held ? material.surfaceContainerHighest : rest;
  // A row whose Machine is not connected is muted, not dimmed: its text stays readable, its
  // second line says why, and its actions are unavailable.
  const offline = connection !== "connected";
  const content = checked
    ? material.onPrimaryContainer
    : offline
      ? material.onSurfaceVariant
      : colors.text;
  const secondary = checked ? material.onPrimaryContainer : colors.secondaryText;

  const actions = [
    item(text.newTab, commands.newTab, { leaves: true }),
    item(text.renameWorkspace, commands.rename),
    ...(worktrees === null
      ? []
      : [
          <HorizontalDivider key="worktree-divider" />,
          item(text.newWorktree, worktrees.newWorktree, { leaves: true }),
          item(text.removeWorktree, worktrees.removeWorktree, { leaves: true }),
        ]),
    <HorizontalDivider key="divider" />,
    item(text.killWorkspace, commands.kill),
  ];

  return (
    <SwipeRow enabled={commands.swipes} onSwipe={commands.kill.onPress} resetToken={closedAlerts}>
      {commands.swipes && (
        <SwipeRow.Background>
          <Box
            contentAlignment="centerEnd"
            modifiers={[
              fillMaxSize(),
              // A point inside the row's edge, so its smoothed corners don't show the color.
              padding(1, 1, 1, 1),
              clip(Shapes.RoundedCorner(ROW_CORNER)),
              background(material.errorContainer),
              padding(0, 0, 32, 0),
            ]}
          >
            <Icon
              source={deleteIcon}
              tint={material.onErrorContainer}
              contentDescription={text.killWorkspace}
            />
          </Box>
        </SwipeRow.Background>
      )}
      <SwipeRow.Content>
        <DropdownMenu
          expanded={held}
          onDismissRequest={close}
          color={material.surfaceContainerHigh}
          cornerRadius={MENU_CORNER}
          shadowElevation={MENU_ELEVATION}
        >
          <DropdownMenu.Trigger>
            <Surface
              color={fill}
              contentColor={content}
              modifiers={[
                fillMaxWidth(),
                clip(Shapes.RoundedCorner(ROW_CORNER)),
                ...(commands.underway === null
                  ? [combinedClickable({ onClick: onPick, onLongClick: () => setHeld(true) })]
                  : []),
              ]}
            >
              <Row
                verticalAlignment="center"
                horizontalArrangement={{ spacedBy: 12 }}
                modifiers={[
                  fillMaxWidth(),
                  defaultMinSize({ minHeight: ROW_HEIGHT }),
                  padding(indented ? MEMBER_INSET : 16, 8, 16, 8),
                ]}
              >
                <Column modifiers={[weight(1)]}>
                  <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 8 }}>
                    <Text
                      maxLines={1}
                      overflow="ellipsis"
                      style={{ typography: "bodyLarge" }}
                      modifiers={[weight(1)]}
                    >
                      {row.workspace.name}
                    </Text>
                    <Text
                      maxLines={1}
                      overflow="ellipsis"
                      style={{ typography: "bodyMedium" }}
                      color={secondary}
                    >
                      {row.machineName}
                    </Text>
                  </Row>
                  <Row verticalAlignment="center" horizontalArrangement={{ spacedBy: 4 }}>
                    {offline && (
                      <Icon
                        source={offlineIcon}
                        tint={secondary}
                        contentDescription={undefined}
                        modifiers={[size(16, 16)]}
                      />
                    )}
                    {detail.kind === "worktree" && (
                      <Icon
                        source={branchIcon}
                        tint={secondary}
                        contentDescription={undefined}
                        modifiers={[size(16, 16)]}
                      />
                    )}
                    <Text
                      maxLines={1}
                      overflow="ellipsis"
                      style={{ typography: "bodyMedium" }}
                      color={secondary}
                    >
                      {second}
                    </Text>
                  </Row>
                </Column>
                {checked && <Icon source={checkIcon} contentDescription={text.current} />}
              </Row>
            </Surface>
          </DropdownMenu.Trigger>
          <DropdownMenu.Items>{actions}</DropdownMenu.Items>
        </DropdownMenu>
      </SwipeRow.Content>
    </SwipeRow>
  );
}
