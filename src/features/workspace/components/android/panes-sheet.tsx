import { Box, Column, ModalBottomSheet, Text, useMaterialColors } from "@expo/ui/jetpack-compose";
import { fillMaxWidth, padding, verticalScroll } from "@expo/ui/jetpack-compose/modifiers";
import type { ReactNode } from "react";

import { heading } from "@/modules/compose-modifiers";
import type { Tab } from "@/shared/machines/model";

import { text } from "../../text";
import type { Screens } from "../../use-pane-previews";
import type { TabCommands } from "../../use-tab-commands";
import { CardGrid } from "./card-grid";

/** Below the content; the sheet keeps clear of the navigation bar itself. */
const SHEET_BOTTOM = 16;

/**
 * The Panes of one Tab, in the grid the Tabs use, with New Pane last. It stays open as Panes
 * come and go, and closes when its Tab does.
 */
export function PanesSheet({
  tab,
  commands,
  screens,
  snackbar,
}: {
  tab: Tab;
  commands: TabCommands;
  /** The Panes' last screens, by Pane. */
  screens: Screens;
  /** The screen's snackbar, which shows here while the sheet covers the screen. */
  snackbar: ReactNode;
}) {
  const material = useMaterialColors();
  return (
    <ModalBottomSheet
      onDismissRequest={commands.closePanes}
      containerColor={material.surfaceContainerLow}
      skipPartiallyExpanded
    >
      <Box modifiers={[fillMaxWidth()]}>
        <Column
          verticalArrangement={{ spacedBy: 16 }}
          modifiers={[fillMaxWidth(), verticalScroll(), padding(0, 0, 0, SHEET_BOTTOM)]}
        >
          <Text style={{ typography: "titleLarge" }} modifiers={[padding(24, 0, 24, 0), heading()]}>
            {text.panes}
          </Text>
          <CardGrid
            screens={screens}
            cards={tab.panes.map((pane) => {
              const close = () => commands.closePane(tab, pane);
              return {
                key: pane.id,
                name: pane.name,
                split: { kind: "pane", pane },
                // A Pane fills the screen when picked; that screen is not built yet.
                onPress: () => {},
                closeLabel: text.closePane,
                asks: commands.asks(tab, pane),
                onClose: close,
                menu: [{ label: text.closePane, control: { onPress: close } }],
              };
            })}
            addLabel={text.newPane}
            onAdd={() => commands.newPane(tab)}
            // Closing the last Pane closes its Tab, which may ask first.
            closing={(key) => commands.closing(key) || commands.closing(tab.id)}
          />
        </Column>
        {snackbar}
      </Box>
    </ModalBottomSheet>
  );
}
