import addIcon from "@expo/material-symbols/add.xml";
import {
  Box,
  Column,
  FilledIconButton,
  Icon,
  ModalBottomSheet,
  Row,
  Text,
  useMaterialColors,
  type ModalBottomSheetRef,
} from "@expo/ui/jetpack-compose";
import { fillMaxWidth, padding, verticalScroll, weight } from "@expo/ui/jetpack-compose/modifiers";
import { useRef, useState, type ReactNode } from "react";

import { heading } from "@/modules/compose-modifiers";
import type { Tab } from "@/shared/machines/model";

import { endsSheet } from "../../panes-sheet";
import { text } from "../../text";
import type { Screens } from "../../use-pane-previews";
import type { TabCommands } from "../../use-tab-commands";
import { CardGrid } from "./card-grid";

/** Below the content; the sheet keeps clear of the navigation bar itself. */
const SHEET_BOTTOM = 16;

/**
 * The Panes of one Tab, in the grid the Tabs use, under a header with New Pane at its end, level
 * with the sheet's title. It stays open as Panes
 * come and go, and closes when its Tab does, or as the swiped card of its last Pane leaves.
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
  const sheet = useRef<ModalBottomSheetRef>(null);
  // The sheet slides away after a swipe that `endsSheet`; New Pane waits for nothing meanwhile.
  const [ending, setEnding] = useState(false);
  return (
    <ModalBottomSheet
      ref={sheet}
      // Both closes name their Tab, so a late one cannot close the sheet of the next Tab.
      onDismissRequest={() => commands.closePanes(tab.id)}
      containerColor={material.surfaceContainerLow}
      skipPartiallyExpanded
    >
      <Box modifiers={[fillMaxWidth()]}>
        <Column
          verticalArrangement={{ spacedBy: 16 }}
          modifiers={[fillMaxWidth(), verticalScroll(), padding(0, 0, 0, SHEET_BOTTOM)]}
        >
          <Row verticalAlignment="center" modifiers={[fillMaxWidth(), padding(24, 0, 16, 0)]}>
            <Text style={{ typography: "titleLarge" }} modifiers={[weight(1), heading()]}>
              {text.panes}
            </Text>
            {/* As the bar's New Tab, so the two plus buttons look alike. */}
            <FilledIconButton
              enabled={!ending}
              onClick={() => commands.newPane(tab)}
              colors={{
                containerColor: material.surfaceContainerHigh,
                contentColor: material.onSurface,
              }}
            >
              <Icon source={addIcon} contentDescription={text.newPane} />
            </FilledIconButton>
          </Row>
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
            // Closing the last Pane closes its Tab, which may ask first.
            closing={(key) => commands.closing(key) || commands.closing(tab.id)}
            onSwiped={(card) => {
              if (!endsSheet(tab, card)) return;
              setEnding(true);
              void (sheet.current?.hide() ?? Promise.resolve()).then(() =>
                commands.closePanes(tab.id),
              );
            }}
          />
        </Column>
        {snackbar}
      </Box>
    </ModalBottomSheet>
  );
}
