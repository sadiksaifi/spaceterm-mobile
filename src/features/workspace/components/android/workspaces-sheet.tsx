import branchIcon from "@expo/material-symbols/account_tree.xml";
import addIcon from "@expo/material-symbols/add.xml";
import backIcon from "@expo/material-symbols/arrow_back.xml";
import checkIcon from "@expo/material-symbols/check.xml";
import chevronIcon from "@expo/material-symbols/chevron_right.xml";
import offlineIcon from "@expo/material-symbols/cloud_off.xml";
import deleteIcon from "@expo/material-symbols/delete.xml";
import {
  Box,
  Column,
  DropdownMenu,
  DropdownMenuItem,
  FilledIconButton,
  HorizontalDivider,
  Icon,
  ModalBottomSheet,
  type ModalBottomSheetRef,
  Row,
  Surface,
  Text,
  useMaterialColors,
} from "@expo/ui/jetpack-compose";
import {
  alpha,
  background,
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
import type { WorkspaceRow } from "@/features/home/model";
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

/**
 * Search and New Workspace, then the Workspaces Home lists, with the one on screen filled and
 * checked. Picking a Workspace closes the sheet on it. Touch and hold a row for its menu, whose
 * Worktree item opens the row's Worktrees in its place.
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
  // Closed, the sheet slides down before it leaves, however it was closed. Gone, it takes a
  // switch to another Workspace again: the first one asked of it ran as it started down.
  const session = useWorkspace();
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  const sheet = useRef<ModalBottomSheetRef>(null);
  const search = useRef<SearchBarRef>(null);
  const searching = useRef(false);
  const gone = useEffectEvent(() => session.sheetGone());
  // Whether the sheet is down, or on its way there, and still here. On its way it takes no touch
  // above it, and off the screen none at all, so the bar under it can ask for it again before it
  // has left. It then comes back up, as a sheet that went and was opened again.
  const down = useRef(false);
  // The times the person took the sheet down, which the system says once it is down. Counted, so
  // the effect runs for a sheet asked for again before its close has rendered.
  const [dismissals, setDismissals] = useState(0);
  const dismissed = () => {
    down.current = true;
    setDismissals((count) => count + 1);
    onClose();
  };
  useEffect(() => {
    if (!shown) return;
    if (open) {
      if (!down.current) return;
      down.current = false;
      gone();
      void sheet.current?.expand();
      return;
    }
    down.current = true;
    let mounted = true;
    const close = async () => {
      // The full-screen search is a window over the sheet, which would stay up, keyboard and
      // all, as the sheet slides away under it. It closes at once first. The picture cover()
      // leaves fills the sheet's window, which does not move as the sheet slides, so it goes too.
      if (searching.current) {
        await search.current?.cover();
        await search.current?.uncover();
      }
      // hide() resolves also when Back, a drag or a tap outside cuts the slide short, so those
      // are off while the sheet closes. It fails for a sheet closed before its view has come up,
      // as by Back pressed right after the sheet was asked for. That sheet has no slide to wait
      // for, and leaves as the others do.
      await sheet.current?.hide().catch(() => {});
    };
    void close().then(() => {
      if (!mounted) return;
      down.current = false;
      setShown(false);
      gone();
    });
    return () => {
      mounted = false;
    };
  }, [open, shown, dismissals]);
  if (!shown) return null;
  return (
    <SheetContent
      sheet={sheet}
      search={search}
      onSearching={(on) => (searching.current = on)}
      closing={!open}
      onClose={onClose}
      onDismissed={dismissed}
      snackbar={snackbar}
    />
  );
}

function SheetContent({
  sheet,
  search,
  onSearching,
  closing,
  onClose,
  onDismissed,
  snackbar,
}: {
  sheet: RefObject<ModalBottomSheetRef | null>;
  search: RefObject<SearchBarRef | null>;
  onSearching: (searching: boolean) => void;
  /** The sheet is sliding down, and takes no Back, drag or tap outside. */
  closing: boolean;
  /** A row or a button closes the sheet, which is still up. */
  onClose: () => void;
  /** Back, a drag or a tap outside took the sheet down. */
  onDismissed: () => void;
  snackbar: ReactNode;
}) {
  const session = useWorkspace();
  const { rows, alerts, onNewWorkspace } = session;
  const selected = session.row.key;
  const material = useMaterialColors();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const needle = query.trim().toLocaleLowerCase();
  const shown =
    needle === ""
      ? rows
      : rows.filter((row) => row.workspace.name.toLocaleLowerCase().includes(needle));
  const list = (
    listed: readonly WorkspaceRow[],
    rest: ColorValue,
    inset: ReturnType<typeof padding> | undefined,
  ) => (
    <Column
      verticalArrangement={{ spacedBy: 2 }}
      modifiers={[fillMaxWidth(), verticalScroll(), ...(inset ? [inset] : [])]}
    >
      {listed.map((row) => (
        <SheetRow
          key={row.key}
          row={row}
          checked={row.key === selected}
          rest={rest}
          commands={rowCommands(row, alerts.handlers, alerts.underway.get(row.key) ?? null)}
          detail={rowDetail(row, session.worktreesOf(row))}
          worktrees={session.worktreeMenu(row)}
          closedAlerts={alerts.closed}
          onMenu={onClose}
          onPick={() => {
            onClose();
            session.switchTo(row);
          }}
        />
      ))}
    </Column>
  );

  return (
    <ModalBottomSheet
      ref={sheet}
      onDismissRequest={onDismissed}
      sheetGesturesEnabled={!closing}
      properties={{ shouldDismissOnBackPress: !closing, shouldDismissOnClickOutside: !closing }}
      containerColor={material.surfaceContainerLow}
      skipPartiallyExpanded
      // The only keyboard is the full-screen search's. Material would grow the sheet under it and
      // learn it closed only after it slid away, so the search would collapse to a raised bar.
      keyboardInsets={false}
    >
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
              onExpandedChange={(expanded) => {
                setSearching(expanded);
                onSearching(expanded);
              }}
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
          {list(rows, material.surfaceContainerLow, undefined)}
        </Column>
        {!searching && snackbar}
      </Box>
    </ModalBottomSheet>
  );
}

/**
 * The Workspace's name with its Machine at the end, over its active Worktree or its directory,
 * and the Machine's state while it is not connected.
 */
function SheetRow({
  row,
  checked,
  rest,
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
  // The menu shows the row's actions, or its Worktrees in their place.
  const [held, setHeld] = useState<"actions" | "worktrees" | null>(null);
  const { connection } = row;
  const second =
    connection === "connected"
      ? detail.text
      : `${detail.text} · ${connectionStateText(connection)}`;
  const close = () => setHeld(null);
  const item = (
    label: string,
    { onPress }: Control,
    {
      leaves = false,
      trailing,
      leading,
    }: { leaves?: boolean; trailing?: number; leading?: number } = {},
  ) => (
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
      {leading !== undefined && (
        <DropdownMenuItem.LeadingIcon>
          <Icon source={leading} contentDescription={undefined} />
        </DropdownMenuItem.LeadingIcon>
      )}
      <DropdownMenuItem.Text>
        <Text>{label}</Text>
      </DropdownMenuItem.Text>
      {trailing !== undefined && (
        <DropdownMenuItem.TrailingIcon>
          <Icon source={trailing} contentDescription={undefined} />
        </DropdownMenuItem.TrailingIcon>
      )}
    </DropdownMenuItem>
  );
  const fill = checked
    ? material.primaryContainer
    : held !== null
      ? material.surfaceContainerHighest
      : rest;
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
          <DropdownMenuItem
            key="worktree"
            modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
            onClick={() => setHeld("worktrees")}
          >
            <DropdownMenuItem.Text>
              <Text>{text.worktree}</Text>
            </DropdownMenuItem.Text>
            <DropdownMenuItem.TrailingIcon>
              <Icon source={chevronIcon} contentDescription={undefined} />
            </DropdownMenuItem.TrailingIcon>
          </DropdownMenuItem>,
        ]),
    <HorizontalDivider key="divider" />,
    item(text.killWorkspace, commands.kill),
  ];
  const worktreeItems =
    worktrees === null
      ? []
      : [
          <DropdownMenuItem
            key="back"
            modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
            onClick={() => setHeld("actions")}
          >
            <DropdownMenuItem.LeadingIcon>
              <Icon source={backIcon} contentDescription={text.back} />
            </DropdownMenuItem.LeadingIcon>
            <DropdownMenuItem.Text>
              <Text style={{ typography: "titleSmall" }}>{text.worktree}</Text>
            </DropdownMenuItem.Text>
          </DropdownMenuItem>,
          ...worktrees.choices.map((choice) => (
            <DropdownMenuItem
              key={choice.worktree.path}
              enabled={choice.active || !!choice.onPress}
              modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
              onClick={() => {
                close();
                if (!checked && choice.onPress) onMenu();
                choice.onPress?.();
              }}
            >
              <DropdownMenuItem.Text>
                <Text>{choice.worktree.name}</Text>
              </DropdownMenuItem.Text>
              {choice.active && (
                <DropdownMenuItem.TrailingIcon>
                  <Icon source={checkIcon} contentDescription={text.selected} />
                </DropdownMenuItem.TrailingIcon>
              )}
            </DropdownMenuItem>
          )),
          <HorizontalDivider key="divider" />,
          item(text.newWorktree, worktrees.newWorktree, { leaves: true }),
          item(text.removeWorktree, worktrees.removeWorktree, { leaves: true }),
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
          expanded={held !== null}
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
                  ? [combinedClickable({ onClick: onPick, onLongClick: () => setHeld("actions") })]
                  : []),
              ]}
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
          <DropdownMenu.Items>{held === "worktrees" ? worktreeItems : actions}</DropdownMenu.Items>
        </DropdownMenu>
      </SwipeRow.Content>
    </SwipeRow>
  );
}
