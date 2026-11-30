import { Stack } from "expo-router";

import { ContentSlideProvider } from "@/features/workspace/slide-stage";
import WorkspaceFrame from "@/features/workspace/frame";
import { paneOptions } from "@/features/workspace/pane-route";
import { WorkspaceProvider } from "@/features/workspace/session";

// The canvas sits under every Pane screen, so a link to a Pane zooms back out to its canvas.
export const unstable_settings = { anchor: "index" };

export default function WorkspaceLayout() {
  return (
    // A Workspace from another's Workspaces sheet slides in over a picture of that one.
    <ContentSlideProvider>
      <WorkspaceProvider>
        <WorkspaceFrame>
          {/* The Workspace's header and bar stay as Pane screens come and go under them. */}
          <Stack
            screenOptions={{ headerShown: false, contentStyle: { backgroundColor: "transparent" } }}
          >
            {/* The canvas scrolls under the header's glass with the system's soft edge. */}
            <Stack.Screen
              name="index"
              options={{ animation: "none", scrollEdgeEffects: { top: "soft" } }}
            />
            <Stack.Screen name="pane/[paneId]" options={paneOptions} />
          </Stack>
        </WorkspaceFrame>
      </WorkspaceProvider>
    </ContentSlideProvider>
  );
}
