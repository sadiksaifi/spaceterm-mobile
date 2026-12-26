import { Stack } from "expo-router";
import { useState } from "react";

import type { MachinesSnapshot } from "@/shared/machines/model";

import type { Control, HomeActions } from "../../actions";
import { homeView } from "../../model";
import type { RowAlerts } from "../../row-alerts";
import { text } from "../../text";
import { HomeContent } from "./home-content";

/**
 * The Workspaces with the search field and New Workspace in the bottom toolbar. The query lives
 * exactly as long as the field, so a field that goes away takes its filter with it.
 */
export function HomeSearch({
  snapshot,
  actions,
  newWorkspace,
  alerts,
}: {
  snapshot: MachinesSnapshot;
  actions: HomeActions;
  newWorkspace: Control | null;
  alerts: RowAlerts;
}) {
  const [query, setQuery] = useState("");

  return (
    <>
      <HomeContent view={homeView(snapshot, query)} actions={actions} alerts={alerts} />
      <Stack.SearchBar
        placeholder={text.searchWorkspaces}
        // As the bar hides and comes back, a SwiftUI List moves past its place and jumps back.
        hideNavigationBar={false}
        onChangeText={(event) => setQuery(event.nativeEvent.text)}
        onCancelButtonPress={() => setQuery("")}
      />
      <Stack.Toolbar placement="bottom">
        <Stack.Toolbar.SearchBarSlot />
        <Stack.Toolbar.Spacer />
        {/* The label names the button for VoiceOver; a bar button with an icon shows only the icon. */}
        {newWorkspace && (
          <Stack.Toolbar.Button
            icon="plus"
            disabled={!newWorkspace.onPress}
            onPress={newWorkspace.onPress}
            separateBackground
          >
            {text.newWorkspace}
          </Stack.Toolbar.Button>
        )}
      </Stack.Toolbar>
    </>
  );
}
