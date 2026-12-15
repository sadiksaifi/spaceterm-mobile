import addIcon from "@expo/material-symbols/add.xml";
import backIcon from "@expo/material-symbols/arrow_back.xml";
import closeIcon from "@expo/material-symbols/close.xml";
import zoomOutIcon from "@expo/material-symbols/close_fullscreen.xml";
import moreIcon from "@expo/material-symbols/more_vert.xml";
import stacksIcon from "@expo/material-symbols/stacks.xml";
import {
  Box,
  Column,
  DropdownMenu,
  DropdownMenuItem,
  FilledIconButton,
  HorizontalDivider,
  Icon,
  IconButton,
  Text,
  TopAppBar,
  useMaterialColors,
} from "@expo/ui/jetpack-compose";
import {
  alpha,
  background,
  defaultMinSize,
  fillMaxSize,
  size,
} from "@expo/ui/jetpack-compose/modifiers";
import { Stack, usePreventRemove } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Control } from "@/features/home/actions";
import { RowAlertsView } from "@/features/home/components/android/row-alerts";
import { Unreachable } from "@/features/home/components/android/states/unreachable";
import type { RowFailure } from "@/features/home/row-alerts";
import type { Pane } from "@/shared/machines/model";
import { text as homeText } from "@/features/home/text";
import { heading } from "@/modules/compose-modifiers";
import { PillBar } from "@/modules/pill-bar/jetpack-compose";
import { useColors } from "@/shared/theme/colors";
import { ScreenHost } from "@/shared/ui/android/screen-host";
import { SnackbarSlot, useSnackbar } from "@/shared/ui/android/snackbar";

import { FindBar } from "./components/android/find-bar";
import { RemovalDialogs } from "./components/android/removal-dialogs";
import { TabDialogs } from "./components/android/tab-dialogs";
import { WorkspacesSheet } from "./components/android/workspaces-sheet";
import type FrameContract from "./frame";
import {
  BarInset,
  headerText,
  LiveTerminals,
  moreMenu,
  type HeaderText,
  type TerminalControls,
} from "./frame-model";
import { dropGrownCover, useGrowingPane } from "./growing-pane";
import { useLiveTerminals } from "./live-terminal-state";
import { useWorkspace, type WorkspaceSession } from "./session";
import { SlideStage } from "./slide-stage";
import { useTerminalColors } from "./terminal";
import { failureText, text } from "./text";
import type { TabFailure } from "./use-tab-commands";

/** The bar's metrics from the mockups. */
const BAR_HEIGHT = 56;
/** The bar sits this far above the gesture area. */
const BAR_MARGIN = 16;
const SIDE = 16;
/** Material's small top app bar. */
const TOP_BAR_HEIGHT = 64;
/** Room for a snackbar above the bar. */
const SNACKBAR_ROOM = 96;
const MENU_CORNER = 16;
const MENU_ELEVATION = 3;
const MENU_WIDTH = 220;
/** How long the cover keeps what it said after it stops showing. */
const COVER_KEPT = 300;

/**
 * The Workspace's top app bar and bottom bar around its routes, which stay as a Pane screen comes
 * and goes. The title names what is on screen: the Workspace over its Machine on the canvas, the
 * Pane over its Workspace on a Pane screen, and the split asked for while it waits for a Pane.
 */
export default function WorkspaceFrame({ children }: { children: ReactNode }) {
  const session = useWorkspace();
  const { commands, alerts, row, picking } = session;
  // A card growing into its Pane's screen is named as it starts, before its screen is there.
  const growing = useGrowingPane();
  const named = session.named ?? growing;
  const terminalColors = useTerminalColors();
  const colors = useColors();
  const material = useMaterialColors();
  const insets = useSafeAreaInsets();
  const bottom = insets.bottom + BAR_MARGIN;
  // The page as laid out, and until then as it will be.
  const connected = session.view.kind === "tabs";
  const { view, sheet } = session;
  const [terminals, register] = useLiveTerminals();
  const page = session.zoomed ?? session.only;
  const terminal = page === null ? null : (terminals.get(page.id) ?? null);
  // The Machine's state covers the upload's own controls, so it offers its Cancel: the upload of
  // the Pane screen on top, which stays under it, or of the Pane the canvas shows whole.
  const covering = session.onTop ?? page?.id ?? null;
  const cancelUpload = (covering === null ? null : terminals.get(covering)?.cancelUpload) ?? null;
  const covered = view.kind === "unreachable";
  // What the cover says, kept a moment after the Machine is back, so it leaves whole.
  const [cover, setCover] = useState(covered ? { state: view.state, machine: view.machine } : null);
  if (covered && (cover?.state !== view.state || cover.machine !== view.machine)) {
    setCover({ state: view.state, machine: view.machine });
  }
  useEffect(() => {
    if (covered) return;
    const timer = setTimeout(() => setCover(null), COVER_KEPT);
    return () => clearTimeout(timer);
  }, [covered]);

  // Back cancels Split Right or Split Down rather than leave the Workspace.
  usePreventRemove(picking !== null, () => session.pickSplit(null));

  // Android reports a refused command in a snackbar above the bar, which leaves the canvas usable.
  const failure: TabFailure | RowFailure | null = commands.failure ?? alerts.failure;
  const snackbar = useSnackbar(
    failure,
    (shown) => ({
      message: isRowFailure(shown)
        ? homeText.failedTitle(shown.command, shown.row.workspace.name)
        : failureText(shown),
      actionLabel: text.tryAgain,
    }),
    (shown) => (isRowFailure(shown) ? alerts.retry(shown) : commands.retry(shown)),
    (shown) =>
      isRowFailure(shown) ? alerts.dismissFailure(shown) : commands.dismissFailure(shown),
  );

  const barButton = (icon: number, label: string, onClick: (() => void) | undefined) => (
    <FilledIconButton
      enabled={!!onClick}
      onClick={onClick}
      colors={{ containerColor: material.surfaceContainerHigh, contentColor: material.onSurface }}
      modifiers={[size(BAR_HEIGHT, BAR_HEIGHT)]}
    >
      <Icon source={icon} contentDescription={label} />
    </FilledIconButton>
  );

  return (
    <View style={[styles.fill, { backgroundColor: colors.background }]}>
      {/* Compose draws the top app bar. */}
      <Stack.Screen options={{ headerShown: false }} />
      <View style={{ height: insets.top + TOP_BAR_HEIGHT }}>
        <ScreenHost>
          <Header
            session={session}
            named={named}
            header={headerText({ ...session, named })}
            terminal={terminal}
          />
        </ScreenHost>
      </View>
      <View style={styles.fill}>
        {/* Under the Machine's state, the routes take no touch and are hidden from TalkBack. */}
        <SlideStage page={terminalColors.background}>
          <View
            style={styles.fill}
            pointerEvents={covered ? "none" : "auto"}
            importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
          >
            <LiveTerminals value={register}>
              <BarInset value={bottom + BAR_HEIGHT}>{children}</BarInset>
            </LiveTerminals>
          </View>
          {/* The Machine's state covers the canvas and a Pane screen alike, which stay under it.
              It is part of what the stage moves, so a switch to another Workspace slides the
              state away, not the screen it covered. The cover is always there and shows by its
              alpha: Compose draws a changed alpha and the header's changed title in the same
              frame, one frame after React Native would draw a view of its own. */}
          <View
            style={StyleSheet.absoluteFill}
            pointerEvents={covered ? "auto" : "none"}
            importantForAccessibility={covered ? "auto" : "no-hide-descendants"}
          >
            <ScreenHost>
              <Box
                modifiers={[fillMaxSize(), alpha(covered ? 1 : 0), background(colors.background)]}
              >
                {cover !== null && (
                  <Unreachable
                    view={{ kind: "unreachable", ...cover }}
                    actions={{
                      onTryAgain: session.onTryAgain,
                      onMachineSettings: session.onMachineSettings,
                      onGetDesktop: () => {},
                    }}
                    bottom={bottom + BAR_HEIGHT}
                    extra={
                      cancelUpload ? { label: text.upload.cancel, onPress: cancelUpload } : null
                    }
                  />
                )}
              </Box>
            </ScreenHost>
          </View>
        </SlideStage>
        {failure !== null && !sheet && (
          <View style={[styles.snackbar, { bottom: bottom + BAR_HEIGHT }]} pointerEvents="box-none">
            <ScreenHost>
              <Box modifiers={[fillMaxSize()]}>
                <SnackbarSlot {...snackbar} bottom={8} />
              </Box>
            </ScreenHost>
          </View>
        )}
        <View style={[styles.bar, { height: bottom + BAR_HEIGHT }]}>
          <ScreenHost>
            <PillBar
              pills={commands.tabs.map((tab) => ({ key: tab.id, name: tab.name }))}
              selected={session.tab?.id ?? ""}
              bottom={bottom}
              side={SIDE}
              modifiers={[fillMaxSize()]}
              onSelect={session.switchTab}
              onReselect={session.reselectTab}
            >
              <PillBar.Leading>
                {barButton(stacksIcon, text.workspaces, session.openWorkspaces)}
              </PillBar.Leading>
              <PillBar.Trailing>
                {barButton(addIcon, text.newTab, connected ? commands.newTab : undefined)}
              </PillBar.Trailing>
            </PillBar>
            <WorkspacesSheet
              open={sheet}
              onClose={session.closeWorkspaces}
              snackbar={<SnackbarSlot {...snackbar} bottom={insets.bottom + 16} />}
            />
            <TabDialogs commands={commands} />
            <RemovalDialogs removal={session.removal} machine={row.machineName} />
            <RowAlertsView alerts={alerts} />
          </ScreenHost>
        </View>
      </View>
    </View>
  );
}

function Header({
  session,
  named,
  header,
  terminal,
}: {
  session: WorkspaceSession;
  /** The Pane the header names: the one zoomed into, or the one whose card is growing. */
  named: Pane | null;
  header: HeaderText;
  /**
   * The live terminal on the whole page, whose Paste and Find the More menu offers. The bar turns
   * into its Find while that is open.
   */
  terminal: TerminalControls | null;
}) {
  const { picking } = session;
  const colors = useColors();
  const material = useMaterialColors();
  if (terminal?.finding)
    return <FindBar finding={terminal.finding} background={colors.background} />;
  return (
    <TopAppBar colors={{ containerColor: colors.background }}>
      <TopAppBar.NavigationIcon>
        {/* One button for Zoom Out and Back, with both icons in it and one of them shown, so it
            changes with the title. Compose draws a new button, or a new icon in it, a frame or
            two after the title. */}
        <IconButton
          onClick={
            named !== null
              ? // A card still growing has no screen to zoom out of yet: it goes back to its tile.
                session.named === null
                ? () => void dropGrownCover()
                : session.zoomOut
              : picking !== null
                ? () => session.pickSplit(null)
                : session.onBack
          }
        >
          <Box contentAlignment="center">
            <Icon
              source={zoomOutIcon}
              contentDescription={named !== null ? text.zoomOut : undefined}
              modifiers={[alpha(named !== null ? 1 : 0)]}
            />
            <Icon
              source={backIcon}
              contentDescription={named !== null ? undefined : text.back}
              modifiers={[alpha(named !== null ? 0 : 1)]}
            />
          </Box>
        </IconButton>
      </TopAppBar.NavigationIcon>
      {/* The top app bar has no subtitle slot, so the title stacks both lines in the type
          Material gives a subtitle. */}
      <TopAppBar.Title>
        <Column>
          <Text
            maxLines={1}
            overflow="ellipsis"
            style={{ typography: "titleLarge" }}
            modifiers={[heading()]}
          >
            {header.title}
          </Text>
          {header.subtitle !== null && (
            <Text
              maxLines={1}
              overflow="ellipsis"
              color={material.onSurfaceVariant}
              style={{ typography: "labelMedium" }}
            >
              {header.subtitle}
            </Text>
          )}
        </Column>
      </TopAppBar.Title>
      <TopAppBar.Actions>
        {picking !== null ? (
          <IconButton onClick={() => session.pickSplit(null)}>
            <Icon source={closeIcon} contentDescription={text.cancelSplit} />
          </IconButton>
        ) : (
          <MoreMenu session={session} terminal={terminal} />
        )}
      </TopAppBar.Actions>
    </TopAppBar>
  );
}

/**
 * Paste and Find on a live terminal's page, Split right and Split down, then Close pane on a Pane
 * screen, and Close Tab. No item is red.
 */
function MoreMenu({
  session,
  terminal,
}: {
  session: WorkspaceSession;
  terminal: TerminalControls | null;
}) {
  const material = useMaterialColors();
  const [expanded, setExpanded] = useState(false);
  const menu = moreMenu(session, terminal);
  const item = (label: string, { onPress }: Control) => (
    <DropdownMenuItem
      key={label}
      enabled={!!onPress}
      modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
      onClick={() => {
        setExpanded(false);
        onPress?.();
      }}
    >
      <DropdownMenuItem.Text>
        <Text>{label}</Text>
      </DropdownMenuItem.Text>
    </DropdownMenuItem>
  );
  return (
    // The menu opens and closes at the press, natively: `expanded` reaches it a frame or more
    // later, and a press on an item in that time would find no menu.
    <DropdownMenu
      expanded={expanded}
      followsPress
      onDismissRequest={() => setExpanded(false)}
      color={material.surfaceContainerHigh}
      cornerRadius={MENU_CORNER}
      shadowElevation={MENU_ELEVATION}
    >
      <DropdownMenu.Trigger>
        <IconButton onClick={() => setExpanded(true)}>
          <Icon source={moreIcon} contentDescription={text.more} />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Items>
        {menu.paste !== null && item(text.paste, menu.paste)}
        {menu.find !== null && item(text.find, menu.find)}
        {(menu.paste !== null || menu.find !== null) && <HorizontalDivider />}
        {item(text.splitRight, menu.splitRight)}
        {item(text.splitDown, menu.splitDown)}
        <HorizontalDivider />
        {menu.closePane !== null && item(text.closePane, menu.closePane)}
        {item(text.closeTab, menu.closeTab)}
      </DropdownMenu.Items>
    </DropdownMenu>
  );
}

function isRowFailure(failure: TabFailure | RowFailure): failure is RowFailure {
  return "row" in failure;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0 },
  snackbar: { position: "absolute", left: 0, right: 0, height: SNACKBAR_ROOM },
});

WorkspaceFrame satisfies typeof FrameContract;
