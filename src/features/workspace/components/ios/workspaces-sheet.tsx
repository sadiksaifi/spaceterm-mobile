import {
  BottomSheet,
  Button,
  ContextMenu,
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
  ZStack,
  type TextFieldRef,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityLabel,
  animation,
  Animation,
  autocorrectionDisabled,
  blur,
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
  opacity,
  padding,
  presentationDetents,
  presentationDragIndicator,
  type PresentationDetent,
  shapes,
  submitLabel,
  textInputAutocapitalization,
  tint,
  truncationMode,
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
import type { WorkspaceRow } from "@/features/home/model";
import { connectionStateText } from "@/shared/machines/text";
import { useColors } from "@/shared/theme/colors";
import { secondary } from "@/shared/ui/ios/modifiers";

import { useWorkspace } from "../../session";
import { text } from "../../text";

/**
 * Search and New Workspace, then the Workspaces Home lists, with the one on screen checked. Picking
 * a Workspace closes the sheet on it. Touch and hold a row for its menu. `alertsView` shows Rename
 * and Kill over the sheet while it is open.
 * Search takes the sheet to full height, as the system's search in a sheet does, and New Workspace
 * turns into Cancel, which clears and leaves Search and brings the sheet back to the height it had.
 * Dragging the sheet down from Search cancels it and leaves the sheet at half height.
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
  // Search lasts while the field has the keyboard or a query, so a query sent with the keyboard's
  // Search key keeps its matches in view, at full height, with Cancel.
  const raised = searching || query !== "";
  const field = useRef<TextFieldRef>(null);
  const needle = query.trim().toLocaleLowerCase();
  const shown = rows.filter((row) => row.workspace.name.toLocaleLowerCase().includes(needle));
  // Cancel ends Search and leaves the sheet at the height it had before.
  const cancel = () => {
    setQuery("");
    setSearching(false);
  };
  // The field keeps its own text: the sheet's content stays mounted while it is closed, so it
  // would come back with the old query over every Workspace. Leaving Search clears it.
  useEffect(() => {
    if (raised) return;
    void field.current?.clear();
    void field.current?.blur();
  }, [raised]);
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
    setBrowsing("medium");
    session.sheetGone();
  };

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
          presentationDetents(["medium", "large"], {
            selection: raised ? "large" : browsing,
            onSelectionChange: (detent) => {
              if (detent !== "medium" && detent !== "large") return;
              if (!raised) setBrowsing(detent);
              // Dragged down from Search: the sheet stays where the person left it. Expo moves the
              // sheet only when the selection changes, so the selection follows it down.
              else if (detent === "medium") {
                setBrowsing("medium");
                cancel();
              }
            },
          }),
          presentationDragIndicator("visible"),
        ]}
      >
        {alertsView(
          <VStack spacing={0}>
            <HStack spacing={12} modifiers={[padding({ top: 24, horizontal: 16, bottom: 4 })]}>
              <SearchField
                field={field}
                query={query}
                onChange={setQuery}
                onFocusChange={setSearching}
              />
              <Button
                onPress={
                  raised
                    ? cancel
                    : onNewWorkspace &&
                      (() => {
                        close();
                        onNewWorkspace();
                      })
                }
                modifiers={[
                  buttonStyle("plain"),
                  disabled(!raised && !onNewWorkspace),
                  accessibilityLabel(raised ? text.cancelSearch : text.newWorkspace),
                ]}
              >
                {/* The glass is a circle as tall as Search, so the two line up. */}
                <ZStack
                  modifiers={[
                    frame({ width: FIELD_HEIGHT, height: FIELD_HEIGHT }),
                    glassEffect({
                      glass: { variant: "regular", interactive: true },
                      shape: "circle",
                    }),
                    contentShape(shapes.circle()),
                  ]}
                >
                  <BlurredSymbol name="plus" shown={!raised} />
                  <BlurredSymbol name="xmark" shown={raised} />
                </ZStack>
              </Button>
            </HStack>
            <List modifiers={[listStyle("plain")]}>
              <Section>
                {shown.map((row) => (
                  <SheetRow
                    key={row.key}
                    row={row}
                    checked={row.key === selected}
                    commands={rowCommands(
                      row,
                      alerts.handlers,
                      alerts.underway.get(row.key) ?? null,
                    )}
                    onMenu={close}
                    onPick={() => {
                      close();
                      session.switchTo(row);
                    }}
                  />
                ))}
              </Section>
            </List>
          </VStack>,
        )}
      </Group>
    </BottomSheet>
  );
}

/**
 * One of two symbols that take each other's place in a blur, as the system's bar changes New
 * Workspace to Cancel on Home. The system's symbol transition draws the plus off to a dot instead.
 */
function BlurredSymbol({ name, shown }: { name: "plus" | "xmark"; shown: boolean }) {
  return (
    <Image
      systemName={name}
      modifiers={[
        font({ size: 22, weight: "medium" }),
        blur(shown ? 0 : 8),
        opacity(shown ? 1 : 0),
        animation(Animation.easeOut({ duration: 0.2 }), shown),
        // The button names itself.
        accessibilityHidden(),
      ]}
    />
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
 * The Workspace's name with its Machine at the end, over its directory, and the Machine's state
 * while it is not connected. The one on screen is checked.
 */
function SheetRow({
  row,
  checked,
  commands,
  onMenu,
  onPick,
}: {
  row: WorkspaceRow;
  checked: boolean;
  commands: ReturnType<typeof rowCommands>;
  /** A menu action that leaves the sheet, as changing Workspace does. */
  onMenu: () => void;
  onPick: () => void;
}) {
  const colors = useColors();
  const { connection, workspace } = row;
  const connected = connection === "connected";
  const second = connected
    ? workspace.directory
    : `${workspace.directory} · ${connectionStateText(connection)}`;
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
              {workspace.name}
            </Text>
            <Spacer minLength={8} />
            <Text modifiers={[font({ textStyle: "subheadline" }), secondary, lineLimit(1)]}>
              {row.machineName}
            </Text>
          </HStack>
          <Text
            modifiers={[
              font({ textStyle: "subheadline" }),
              secondary,
              lineLimit(1),
              truncationMode("head"),
            ]}
          >
            {second}
          </Text>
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
