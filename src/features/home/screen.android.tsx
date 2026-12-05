import { Box, Column } from "@expo/ui/jetpack-compose";
import { background, fillMaxSize } from "@expo/ui/jetpack-compose/modifiers";
import { Stack } from "expo-router";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RemovalDialogs } from "@/features/workspace/components/android/removal-dialogs";
import { useColors } from "@/shared/theme/colors";
import { SnackbarSlot, useSnackbar } from "@/shared/ui/android/snackbar";
import { ScreenHost } from "@/shared/ui/android/screen-host";

import { homeControls, type HomeScreenProps } from "./actions";
import { HomeContent } from "./components/android/home-content";
import { HomeSearchBar } from "./components/android/home-search-bar";
import { HomeTopBar } from "./components/android/home-top-bar";
import { NewWorkspaceButton } from "./components/android/new-workspace-button";
import { RowAlertsView } from "./components/android/row-alerts";
import { homeView } from "./model";
import { text } from "./text";
import { useRowAlerts } from "./row-alerts";
import type ScreenContract from "./screen";

/** Space below the last row: room for New Workspace where it shows, a margin otherwise. */
const ROOM_FOR_BUTTON = 96;
const LIST_MARGIN = 16;
/** The snackbar sits above New Workspace: the button's margin, its height, and a gap. */
const ABOVE_BUTTON = 16 + 56 + 16;

export default function HomeScreen({ snapshot, removal, ...actions }: HomeScreenProps) {
  const view = homeView(snapshot);
  const controls = homeControls(view, actions);
  const alerts = useRowAlerts(actions, snapshot);
  // Android reports a refused command in a snackbar, which leaves the list usable.
  const snackbar = useSnackbar(
    alerts.failure,
    (failure) => ({
      message: text.failedTitle(failure.command, failure.row.workspace.name),
      actionLabel: text.tryAgain,
    }),
    alerts.retry,
    alerts.dismissFailure,
  );
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // Full-screen search is a window above the page, so the snackbar moves into it while it is open.
  // The search bar reports no closing when it leaves Home, for example when every Machine is gone.
  const [expanded, setExpanded] = useState(false);
  const searching = expanded && controls.searchable;

  return (
    <>
      {/* Compose draws the top of the screen: the search bar, or the top app bar. */}
      <Stack.Screen options={{ headerShown: false }} />

      <ScreenHost>
        <Box modifiers={[fillMaxSize(), background(colors.groupedBackground)]}>
          <Column modifiers={[fillMaxSize()]}>
            {controls.searchable ? (
              <HomeSearchBar
                snapshot={snapshot}
                actions={actions}
                controls={controls}
                alerts={alerts}
                onSearchingChange={setExpanded}
                overResults={
                  searching && <SnackbarSlot {...snackbar} bottom={insets.bottom + LIST_MARGIN} />
                }
              />
            ) : (
              <HomeTopBar controls={controls} />
            )}
            <HomeContent
              view={view}
              actions={actions}
              alerts={alerts}
              bottomPadding={insets.bottom + (controls.searchable ? ROOM_FOR_BUTTON : LIST_MARGIN)}
            />
          </Column>
          {!searching && (
            <SnackbarSlot
              {...snackbar}
              bottom={insets.bottom + (controls.newWorkspace ? ABOVE_BUTTON : LIST_MARGIN)}
            />
          )}
          {/* These come and go, so they follow the snackbar; it sits clear of the button. */}
          {controls.newWorkspace && <NewWorkspaceButton control={controls.newWorkspace} />}
          <RowAlertsView alerts={alerts} />
          {alerts.alert === null && <RemovalDialogs removal={removal} machine="" retry={false} />}
        </Box>
      </ScreenHost>
    </>
  );
}

HomeScreen satisfies typeof ScreenContract;
