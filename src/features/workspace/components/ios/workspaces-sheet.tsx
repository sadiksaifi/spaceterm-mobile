import {
  BottomSheet,
  Button,
  ContextMenu,
  DisclosureGroup,
  Divider,
  Group,
  HStack,
  Image,
  List,
  Section,
  Spacer,
  SwipeActions,
  Text,
  TextField,
  VStack,
  type TextFieldRef,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  animation,
  Animation,
  autocorrectionDisabled,
  buttonStyle,
  contentShape,
  disabled,
  font,
  foregroundStyle,
  frame,
  glassEffect,
  labelStyle,
  lineLimit,
  listStyle,
  padding,
  presentationDetents,
  presentationDragIndicator,
  contentTransition,
  type PresentationDetent,
  shapes,
  submitLabel,
  textInputAutocapitalization,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { Color } from "expo-router";
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import type { ColorValue } from "react-native";

import { rowCommands, type Control } from "@/features/home/actions";
import { useCollapsedGroups } from "@/features/home/collapsed-groups";
import { listedRows, listEntries } from "@/features/home/groups";
import { GroupLabel } from "@/features/home/components/ios/workspace-list";
import type { WorkspaceRow } from "@/features/home/model";
import { connectionStateText } from "@/shared/machines/text";
import { useColors } from "@/shared/theme/colors";
import { secondary } from "@/shared/ui/ios/modifiers";

import { useWorkspace } from "../../session";
import { text } from "../../text";
import { rowDetail, type WorktreeMenu } from "../../worktree-menu";

/** The sheet's height while searching: the search field and about two Workspaces. */
const SEARCHING: PresentationDetent = { fraction: 0.3 };

/**
 * Search and New Workspace, then the Workspaces Home lists, with the one on screen checked and its
 * Group open. Picking a Workspace closes the sheet on it. Touch and hold a row for its menu. `alertsView` shows Rename and Kill over the sheet while it is open.
 * While Search has the keyboard, New Workspace turns into Cancel, which clears and leaves Search
 * and brings the sheet back to half height, as the system's search does.
 */
export function WorkspacesSheet({
  open,
  onClose,
  alertsView,
}: {
  open: boolean;
  onClose: () => void;
  /** Wraps the sheet's content in the alerts, which show over the topmost view. */
  alertsView: (children: ReactNode) => ReactNode;
}) {
  const session = useWorkspace();
  const { rows, alerts, onNewWorkspace } = session;
  const selected = session.row.key;
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  // The height the person left the sheet at, which it comes back to after Search.
  const [browsing, setBrowsing] = useState<PresentationDetent>("medium");
  // The system raises a sheet by the keyboard's height and to its tallest height, so Search
  // offers only a short one, which rides above the keyboard with the grid in view. SwiftUI needs
  // the selection among the heights offered, and Expo moves the selection after the heights, so
  // for a frame a change between Search and browsing offers both.
  const [settled, setSettled] = useState(false);
  const search = (on: boolean) => {
    setSearching(on);
    requestAnimationFrame(() => setSettled(on));
  };
  const detents: PresentationDetent[] =
    searching !== settled
      ? [SEARCHING, "medium", "large"]
      : searching
        ? [SEARCHING]
        : ["medium", "large"];
  const field = useRef<TextFieldRef>(null);
  const needle = query.trim().toLocaleLowerCase();
  // Search lists the matches on their own, out of their Groups.
  const entries =
    needle === ""
      ? listEntries(rows)
      : rows
          .filter((row) => row.workspace.name.toLocaleLowerCase().includes(needle))
          .map((row) => ({ kind: "workspace" as const, row }));
  useEffect(() => session.listedAs(listedRows(entries)));
  const { collapsed, setCollapsed } = useCollapsedGroups();
  // The Groups opened or closed in this sheet. Until then the Group of the Workspace on screen as
  // it came up is open, and stays open as the sheet slides down for a switch.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const currentGroup = session.row.workspace.group?.id;
  const [up, setUp] = useState({ open, group: currentGroup });
  if (up.open !== open) setUp({ open, group: open ? currentGroup : up.group });
  const expanded = (group: string) =>
    toggled.get(group) ?? (group === up.group || !collapsed.has(group));
  const toggle = (group: string, open: boolean) => {
    setToggled((current) => new Map(current).set(group, open));
    setCollapsed(group, !open);
  };
  // The field keeps its own text: the sheet's content stays mounted while it is closed, so it
  // would come back with the old query over every Workspace. Clearing it clears both.
  // Cancel ends Search and leaves the sheet at the height it had before.
  const cancel = () => {
    void field.current?.clear();
    void field.current?.blur();
    setQuery("");
    search(false);
  };
  const close = () => {
    cancel();
    setBrowsing("medium");
    onClose();
  };
  // Every way down ends here, the ones that never ran `close` too: the Workspace changing under
  // the sheet closes it from outside. The next sheet starts with no search, at half height.
  const gone = () => {
    setQuery("");
    setSearching(false);
    setSettled(false);
    setBrowsing("medium");
    setToggled(new Map());
    session.sheetGone();
  };

  const sheetRow = (row: WorkspaceRow) => (
    <SheetRow
      key={row.key}
      row={row}
      checked={row.key === selected}
      commands={rowCommands(row, alerts.handlers, alerts.underway.get(row.key) ?? null)}
      detail={rowDetail(row)}
      worktrees={session.worktreeMenu(row)}
      onMenu={close}
      onPick={() => {
        close();
        session.switchTo(row);
      }}
    />
  );

  return (
    <BottomSheet
      isPresented={open}
      onIsPresentedChange={(presented) => !presented && close()}
      // Gone, the sheet takes a switch to another Workspace again: the first one asked of it ran
      // as it started down.
      onDismiss={gone}
    >
      <Group
        modifiers={[
          presentationDetents(detents, {
            selection: searching ? SEARCHING : browsing,
            onSelectionChange: (detent) => {
              if (!searching && (detent === "medium" || detent === "large")) setBrowsing(detent);
            },
          }),
          presentationDragIndicator("visible"),
        ]}
      >
        {alertsView(
          <VStack spacing={0}>
            <HStack spacing={12} modifiers={[padding({ top: 24, horizontal: 16, bottom: 4 })]}>
              <SearchField field={field} query={query} onChange={setQuery} onFocusChange={search} />
              <Button
                onPress={
                  searching
                    ? cancel
                    : onNewWorkspace &&
                      (() => {
                        close();
                        onNewWorkspace();
                      })
                }
                modifiers={[
                  buttonStyle("plain"),
                  disabled(!searching && !onNewWorkspace),
                  accessibilityLabel(searching ? text.cancelSearch : text.newWorkspace),
                ]}
              >
                {/* As the system's bar: the plus gives way to the X with the system's symbol
                    transition. The glass is a circle as tall as Search, so the two line up. */}
                <Image
                  systemName={searching ? "xmark" : "plus"}
                  modifiers={[
                    font({ size: 22, weight: "medium" }),
                    contentTransition("symbolEffect"),
                    animation(Animation.snappy(), searching),
                    frame({ width: FIELD_HEIGHT, height: FIELD_HEIGHT }),
                    glassEffect({
                      glass: { variant: "regular", interactive: true },
                      shape: "circle",
                    }),
                    contentShape(shapes.circle()),
                  ]}
                />
              </Button>
            </HStack>
            <List modifiers={[listStyle("plain")]}>
              <Section>
                {entries.map((entry) =>
                  entry.kind === "workspace" ? (
                    sheetRow(entry.row)
                  ) : (
                    <DisclosureGroup
                      key={`group/${entry.id}`}
                      isExpanded={expanded(entry.id)}
                      onIsExpandedChange={(open) => toggle(entry.id, open)}
                    >
                      <DisclosureGroup.Label>
                        <GroupLabel name={entry.name} members={entry.rows.length} />
                      </DisclosureGroup.Label>
                      {entry.rows.map(sheetRow)}
                    </DisclosureGroup>
                  ),
                )}
              </Section>
            </List>
          </VStack>,
        )}
      </Group>
    </BottomSheet>
  );
}

/** The height of the system's search field in a bar, which New Workspace's circle matches. */
const FIELD_HEIGHT = 48;

/** As the system's search field: glass, Search on the keyboard, and Clear while it has text. */
function SearchField({
  field,
  query,
  onChange,
  onFocusChange,
}: {
  field: RefObject<TextFieldRef | null>;
  query: string;
  onChange: (query: string) => void;
  onFocusChange: (focused: boolean) => void;
}) {
  return (
    <HStack
      spacing={8}
      modifiers={[
        padding({ horizontal: 11.5 }),
        frame({ height: FIELD_HEIGHT }),
        // Glass, as the system's search field in a bar.
        glassEffect({ glass: { variant: "regular", interactive: true }, shape: "capsule" }),
      ]}
    >
      <Image
        systemName="magnifyingglass"
        // The size, weight, and color of the system search field's glass.
        modifiers={[font({ size: 17, weight: "medium" }), accessibilityHidden()]}
      />
      <TextField
        ref={field}
        onTextChange={onChange}
        onFocusChange={onFocusChange}
        modifiers={[
          textInputAutocapitalization("never"),
          autocorrectionDisabled(),
          submitLabel("search"),
        ]}
      >
        {/* As bright as the system's placeholder; the default is dimmer. */}
        <TextField.Placeholder>
          <Text modifiers={[foregroundStyle({ type: "color", color: Color.ios.secondaryLabel })]}>
            {text.searchWorkspaces}
          </Text>
        </TextField.Placeholder>
      </TextField>
      {query !== "" && (
        <Button
          onPress={() => {
            void field.current?.clear();
            onChange("");
          }}
          modifiers={[buttonStyle("plain"), accessibilityLabel(text.clearText)]}
        >
          <Image systemName="xmark.circle.fill" modifiers={[font({ size: 17 })]} />
        </Button>
      )}
    </HStack>
  );
}

/**
 * The Workspace's name with its Machine at the end, over its Worktree's branch or its directory,
 * and the Machine's state while it is not connected. The one on screen is checked.
 */
function SheetRow({
  row,
  checked,
  commands,
  detail,
  worktrees,
  onMenu,
  onPick,
}: {
  row: WorkspaceRow;
  checked: boolean;
  commands: ReturnType<typeof rowCommands>;
  detail: ReturnType<typeof rowDetail>;
  worktrees: WorktreeMenu | null;
  /** A menu action that leaves the sheet, as changing Workspace does. */
  onMenu: () => void;
  onPick: () => void;
}) {
  const colors = useColors();
  const { connection } = row;
  const connected = connection === "connected";
  const second = connected ? detail.text : `${detail.text} · ${connectionStateText(connection)}`;
  const button = (
    <Button onPress={onPick} modifiers={[disabled(commands.underway !== null)]}>
      <HStack spacing={8} modifiers={[foregroundStyle({ type: "color", color: colors.text })]}>
        <VStack alignment="leading" spacing={2}>
          <HStack spacing={8}>
            <Text
              modifiers={[
                font({ textStyle: "headline" }),
                lineLimit(1),
                ...(connected ? [] : [secondary]),
              ]}
            >
              {row.workspace.name}
            </Text>
            <Spacer minLength={8} />
            <Text modifiers={[font({ textStyle: "subheadline" }), secondary, lineLimit(1)]}>
              {row.machineName}
            </Text>
          </HStack>
          <HStack spacing={4}>
            {detail.kind === "worktree" && (
              <Image
                systemName="arrow.triangle.branch"
                modifiers={[font({ textStyle: "caption" }), secondary, accessibilityHidden()]}
              />
            )}
            <Text modifiers={[font({ textStyle: "subheadline" }), secondary, lineLimit(1)]}>
              {second}
            </Text>
          </HStack>
        </VStack>
        <Image
          systemName="checkmark"
          modifiers={[
            font({ weight: "semibold" }),
            foregroundStyle({ type: "color", color: checked ? colors.tint : "#00000000" }),
            accessibilityHidden(!checked),
            accessibilityLabel(text.current),
          ]}
        />
      </HStack>
    </Button>
  );
  if (commands.underway !== null) return button;
  const leaving = ({ onPress }: Control): Control => ({
    onPress: onPress && (() => (onMenu(), onPress())),
  });
  const withMenu = (
    <ContextMenu>
      <ContextMenu.Items>
        {menuItem(
          text.newTab,
          "plus.square.on.square",
          checked ? commands.newTab : leaving(commands.newTab),
        )}
        {menuItem(text.renameWorkspace, "pencil", commands.rename)}
        {worktrees !== null && <Divider />}
        {worktrees !== null &&
          menuItem(
            text.newWorktree,
            "arrow.triangle.branch",
            checked ? worktrees.newWorktree : leaving(worktrees.newWorktree),
          )}
        {worktrees !== null &&
          menuItem(
            text.removeWorktree,
            "trash",
            checked ? worktrees.removeWorktree : leaving(worktrees.removeWorktree),
            true,
          )}
        <Divider />
        {menuItem(text.killWorkspace, "xmark", commands.kill, true)}
      </ContextMenu.Items>
      <ContextMenu.Trigger>{button}</ContextMenu.Trigger>
    </ContextMenu>
  );
  if (!commands.swipes) return withMenu;
  // As on Home: two circles with no words; a full swipe is Kill Workspace, which asks first.
  return (
    <SwipeActions>
      {withMenu}
      <SwipeActions.Actions edge="trailing">
        {swipeButton(text.killWorkspace, "xmark", commands.kill, Color.ios.systemRed)}
        {swipeButton(text.renameWorkspace, "pencil", commands.rename)}
      </SwipeActions.Actions>
    </SwipeActions>
  );
}

/** A menu's button, dimmed while its control is unavailable. */
function menuItem(
  label: string,
  symbol: NonNullable<ComponentProps<typeof Button>["systemImage"]>,
  { onPress }: Control,
  destructive = false,
) {
  return (
    <Button
      label={label}
      systemImage={symbol}
      role={destructive ? "destructive" : undefined}
      onPress={onPress}
      modifiers={[disabled(!onPress)]}
    />
  );
}

function swipeButton(
  label: string,
  symbol: "xmark" | "pencil",
  { onPress }: Control,
  color?: ColorValue,
) {
  return (
    <Button
      label={label}
      systemImage={symbol}
      onPress={onPress}
      modifiers={[labelStyle("iconOnly"), ...(color === undefined ? [] : [tint(color)])]}
    />
  );
}
