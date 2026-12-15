import { Host } from "@expo/ui";
import { VStack } from "@expo/ui/swift-ui";
import { frame } from "@expo/ui/swift-ui/modifiers";
import { Stack, usePreventRemove } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import { Animated, Keyboard, StyleSheet, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { RowAlertsView } from "@/features/home/components/ios/row-alerts";
import { Unreachable } from "@/features/home/components/ios/states/unreachable";
import { NavigationSubtitle } from "@/modules/navigation-subtitle";
import { PillBar, type Pill } from "@/modules/pill-bar/ui-kit";
import type { Tab } from "@/shared/machines/model";
import { useColors } from "@/shared/theme/colors";

import { RemovalAlertsView } from "./components/ios/removal-alerts";
import { TabAlertsView } from "./components/ios/tab-alerts";
import { WorkspacesSheet } from "./components/ios/workspaces-sheet";
import type FrameContract from "./frame";
import {
  BarInset,
  HeaderInset,
  headerInset,
  headerText,
  LiveTerminals,
  moreMenu,
} from "./frame-model";
import { dropGrownCover, useGrowingPane } from "./growing-pane";
import { useLiveTerminals } from "./live-terminal-state";
import { useWorkspace } from "./session";
import { SlideStage } from "./slide-stage";
import { useTerminalColors } from "./terminal";
import { text } from "./text";

/** The bar's height from the mockups. */
const BAR_HEIGHT = 48;
/**
 * The height of the system's navigation bar under the status bar, as measured last. Before the
 * first measure, the bar's height on an iPhone held upright.
 */
let headerBar = 54;
/** The bar sits this far into the bottom safe area, as the mockups place it. */
const INTO_SAFE_AREA = 6;
const MIN_BOTTOM = 16;
const SIDE = 28;
/** The bar sits this far above `bottom`, where the stack it was in once put it. */
const RAISE = 8;

/**
 * The Workspace's header and bar around its routes, which stay as a Pane screen zooms in and out.
 * The title names what is on screen: the Workspace over its Machine on the canvas, the Pane over
 * its Workspace on a Pane screen, and the split asked for while it waits for a Pane.
 */
export default function WorkspaceFrame({ children }: { children: ReactNode }) {
  const session = useWorkspace();
  const { commands, alerts, row, picking } = session;
  // A card growing into its Pane's screen is named as it starts, before its screen is there.
  const growing = useGrowingPane();
  const named = session.named ?? growing;
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const terminal = useTerminalColors();
  const bottom = Math.max(insets.bottom - INTO_SAFE_AREA, MIN_BOTTOM);
  const connected = session.view.kind === "tabs";
  const header = headerText({ ...session, named });
  const [terminals, register] = useLiveTerminals();
  const page = session.zoomed ?? session.only;
  const shown = page === null ? null : (terminals.get(page.id) ?? null);
  const menu = moreMenu(session, shown);
  // The Machine's state covers the upload's own controls, so it offers its Cancel: the upload of
  // the Pane screen on top, which stays under it, or of the Pane the canvas shows whole.
  const covering = session.onTop ?? page?.id ?? null;
  const cancelUpload = (covering === null ? null : terminals.get(covering)?.cancelUpload) ?? null;
  const { view, sheet } = session;
  const covered = view.kind === "unreachable";
  const barShown = useBarShown();
  // What the content shows under the header: the Machine's state, a Pane's page, or the canvas,
  // which has no background of its own.
  const under = covered
    ? colors.background
    : session.zoomed !== null || session.only !== null
      ? terminal.background
      : undefined;

  // Back cancels Split Right or Split Down rather than leave the Workspace.
  usePreventRemove(picking !== null, () => session.pickSplit(null));

  // A system alert shows over the topmost view: an open sheet, else the bar.
  const alertsView = (active: boolean) => (content: ReactNode) => (
    <RowAlertsView alerts={alerts} active={active}>
      <TabAlertsView commands={commands} active={active}>
        <RemovalAlertsView removal={session.removal} machine={row.machineName} active={active}>
          {content}
        </RemovalAlertsView>
      </TabAlertsView>
    </RowAlertsView>
  );

  return (
    <>
      {/* The swipe back starts above the bar only, so a swipe on the bar stays there. */}
      <Stack.Screen
        options={{
          title: header.title,
          // Back shows under a swipe that holds the Pane's screen, as the canvas's header does
          // under that screen: it takes no tap until the swipe lets go, as `backHeld` says.
          headerBackVisible: named === null && (!session.backHeld || session.swiping),
          gestureEnabled: named === null && session.zoomed === null && !session.backHeld,
        }}
      />
      <Stack.Title>{header.title}</Stack.Title>
      <NavigationSubtitle text={header.subtitle} />
      {named !== null && (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon="arrow.down.right.and.arrow.up.left"
            accessibilityLabel={text.zoomOut}
            // A card still growing has no screen to zoom out of yet: it goes back to its tile.
            onPress={session.named === null ? () => void dropGrownCover() : session.zoomOut}
          />
        </Stack.Toolbar>
      )}
      <Stack.Toolbar placement="right">
        {picking !== null ? (
          <Stack.Toolbar.Button
            icon="xmark"
            accessibilityLabel={text.cancelSplit}
            onPress={() => session.pickSplit(null)}
          />
        ) : (
          <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel={text.more}>
            {menu.paste !== null && menu.find !== null && (
              <Stack.Toolbar.Menu inline>
                <Stack.Toolbar.MenuAction
                  icon="doc.on.clipboard"
                  disabled={!menu.paste.onPress}
                  onPress={menu.paste.onPress}
                >
                  {text.paste}
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon="doc.text.magnifyingglass"
                  disabled={!menu.find.onPress}
                  onPress={menu.find.onPress}
                >
                  {text.find}
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            )}
            <Stack.Toolbar.Menu inline>
              <Stack.Toolbar.MenuAction
                icon="rectangle.split.2x1"
                disabled={!menu.splitRight.onPress}
                onPress={menu.splitRight.onPress}
              >
                {text.splitRight}
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="rectangle.split.1x2"
                disabled={!menu.splitDown.onPress}
                onPress={menu.splitDown.onPress}
              >
                {text.splitDown}
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
            <Stack.Toolbar.Menu inline>
              {menu.closePane !== null && (
                <Stack.Toolbar.MenuAction
                  icon="xmark.square"
                  destructive
                  disabled={!menu.closePane.onPress}
                  onPress={menu.closePane.onPress}
                >
                  {text.closePane}
                </Stack.Toolbar.MenuAction>
              )}
              <Stack.Toolbar.MenuAction
                icon="xmark"
                destructive
                disabled={!menu.closeTab.onPress}
                onPress={menu.closeTab.onPress}
              >
                {text.closeTab}
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          </Stack.Toolbar.Menu>
        )}
      </Stack.Toolbar>
      <View style={styles.fill}>
        {/* A provider here measures this view's safe area, which takes in the header. It stays
            out of the slide: a view moving under the header has its safe area change as it goes. */}
        <SafeAreaProvider style={styles.fill}>
          <Insets status={insets.top} bar={bottom + RAISE + BAR_HEIGHT}>
            {/* Under the Machine's state, the routes take no touch and are hidden from VoiceOver. */}
            <SlideStage page={terminal.background} under={under}>
              <View
                style={styles.fill}
                pointerEvents={covered ? "none" : "auto"}
                accessibilityElementsHidden={covered}
                importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
              >
                <LiveTerminals value={register}>{children}</LiveTerminals>
              </View>
              {/* The Machine's state covers the canvas and a Pane screen alike, which stay under
                  it. It is part of what the stage moves, so a switch to another Workspace slides
                  the state away, not the screen it covered. */}
              {covered && (
                <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
                  <Host style={[styles.fill, { marginBottom: bottom + BAR_HEIGHT }]}>
                    <Unreachable
                      view={{ kind: "unreachable", state: view.state, machine: view.machine }}
                      actions={{
                        onTryAgain: session.onTryAgain,
                        onMachineSettings: session.onMachineSettings,
                        onGetDesktop: () => {},
                      }}
                      extra={
                        cancelUpload === null
                          ? null
                          : { label: text.upload.cancel, onPress: cancelUpload }
                      }
                    />
                  </Host>
                </View>
              )}
            </SlideStage>
          </Insets>
        </SafeAreaProvider>
        {/* The sheet and the alerts, which draw nothing in the screen itself. */}
        <Host
          style={[styles.bar, { height: BAR_HEIGHT + bottom }]}
          ignoreSafeArea="all"
          pointerEvents="box-none"
        >
          {alertsView(!sheet)(
            <VStack modifiers={[frame({ maxWidth: FILL, maxHeight: FILL, alignment: "bottom" })]}>
              <WorkspacesSheet
                open={sheet}
                onClose={session.closeWorkspaces}
                alertsView={alertsView(sheet)}
              />
            </VStack>,
          )}
        </Host>
        {/* Another Workspace's pills come in placed, not moving from this one's. The bar stays,
            or a tap on Workspaces under way as the Workspace changes is lost. It only hides while
            the keyboard is up: see `useBarShown`. */}
        <Animated.View
          style={[StyleSheet.absoluteFill, { opacity: barShown }]}
          pointerEvents="box-none"
        >
          <PillBar
            style={[styles.pills, { bottom: bottom + RAISE, height: BAR_HEIGHT }]}
            row={row.key}
            pills={commands.tabs.map(tabPill)}
            selected={session.tab?.id ?? ""}
            leading={{
              systemImage: "rectangle.stack",
              label: text.workspaces,
              // The sheet covers the button most of its way down, where a tap brings it back.
              underSheet: true,
              onPress: session.openWorkspaces,
            }}
            trailing={{
              systemImage: "plus",
              label: text.newTab,
              disabled: !connected,
              onPress: commands.newTab,
            }}
            onSelect={session.switchTab}
            onReselect={session.reselectTab}
          />
        </Animated.View>
      </View>
    </>
  );
}

const FILL = Number.POSITIVE_INFINITY;

/** How long the bar takes to come back once the keyboard has gone. */
const BAR_RETURNS_MS = 180;

/**
 * The bar's opacity: none while the keyboard is up, and back once it has gone. The keyboard and
 * the key row over it slide down across the bar as they go, and two glass bars in one place show
 * through each other.
 */
function useBarShown() {
  const [shown] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const hides = Keyboard.addListener("keyboardWillShow", () => {
      shown.stopAnimation();
      shown.setValue(0);
    });
    const returns = Keyboard.addListener("keyboardDidHide", () => {
      Animated.timing(shown, {
        toValue: 1,
        duration: BAR_RETURNS_MS,
        useNativeDriver: true,
      }).start();
    });
    return () => {
      hides.remove();
      returns.remove();
    };
  }, [shown]);
  return shown;
}

/**
 * The header and bar's insets over the routes, from the safe area of the view they are in, and
 * `status`, the safe area around it: see `headerInset`.
 */
function Insets({ status, bar, children }: { status: number; bar: number; children: ReactNode }) {
  const { top } = useSafeAreaInsets();
  const { inset, bar: measured } = headerInset(status, top, headerBar);
  useEffect(() => {
    if (measured !== null) headerBar = measured;
  }, [measured]);
  return (
    <HeaderInset value={inset}>
      <BarInset value={bar}>{children}</BarInset>
    </HeaderInset>
  );
}

/** A Tab's pill, with the work its own Pane reports, as it takes that Pane's name. */
function tabPill(tab: Tab): Pill {
  const pill = { key: tab.id, name: tab.name };
  const progress = tab.panes[0]?.progress;
  return progress === undefined ? pill : { ...pill, progress, status: text.progress(progress) };
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0 },
  pills: { position: "absolute", left: SIDE, right: SIDE },
});

WorkspaceFrame satisfies typeof FrameContract;
