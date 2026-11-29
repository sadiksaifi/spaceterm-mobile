import {
  BottomSheet,
  Button,
  Group,
  HStack,
  Image,
  ScrollView,
  Spacer,
  Text,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityLabel,
  buttonBorderShape,
  buttonStyle,
  disabled,
  font,
  frame,
  padding,
  presentationDetents,
  presentationDragIndicator,
  scrollClipDisabled,
} from "@expo/ui/swift-ui/modifiers";
import { useState, type ReactNode } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Tab } from "@/shared/machines/model";

import { usePanesSheet } from "../../panes-sheet";
import { text } from "../../text";
import type { Screens } from "../../use-pane-previews";
import type { TabCommands } from "../../use-tab-commands";
import { CardGrid, cardGridHeight, type Card } from "./card-grid";
import { menuItem } from "./workspace-bar";

/** The header row, as a sheet's toolbar: 44-point glass buttons, 16 points from its edges. */
const PADDING_TOP = 16;
const HEADER = 44;
const SIDE = 16;
/** The plus's frame inside its glass, which grows it to the header's height. */
const ICON = 28;
const PADDING_BOTTOM = 24;
const SPACING = 14;
/** A sheet short of the full height floats this far inside the screen's edges. */
const SHEET_INSET = 8;

/**
 * The Panes of one Tab, in the grid the Tabs use, under a header with New Pane at its top right,
 * where a sheet's toolbar puts its button. It stays open as Panes come and go, and closes when
 * its Tab does, or as the swiped card of its last Pane leaves.
 */
export function PanesSheet({
  tab,
  within,
  commands,
  screens,
  alertsView,
}: {
  tab: Tab | null;
  /** The Workspace on the screen while its Machine is connected, else `null`. */
  within: string | null;
  commands: TabCommands;
  /** The Panes' last screens, by Pane. */
  screens: Screens;
  /** Wraps the sheet's content in the alerts, which show over the topmost view. */
  alertsView: (children: ReactNode) => ReactNode;
}) {
  const width = useWindowDimensions().width - 2 * SHEET_INSET;
  // The sheet keeps the bottom safe area clear below its content by itself.
  const { bottom } = useSafeAreaInsets();
  // As tall as its Panes, up to the full height.
  // The Tab whose sheet the person pulled to the full height; it stays there for that Tab.
  const [fullFor, setFullFor] = useState<string | null>(null);
  const cards: Card[] = (tab === null ? [] : tab.panes).map((pane) => {
    const close = { onPress: () => tab !== null && commands.closePane(tab, pane) };
    return {
      key: pane.id,
      name: pane.name,
      split: { kind: "pane", pane },
      // A Pane fills the screen when picked; that screen is not built yet.
      onPress: () => {},
      closeLabel: text.closePane,
      asks: tab !== null && commands.asks(tab, pane),
      onClose: close.onPress,
      menu: menuItem(text.closePane, "xmark", close, true),
    };
  });
  const { shown, swipes, onAdd, dismiss } = usePanesSheet(tab, cards, commands, within);
  // From the cards that hold a place in the grid, so the sheet shrinks as a card's slide off ends,
  // with the grid, and not when the Machine drops its Pane. With none, the sheet is closing.
  const fitting =
    shown &&
    swipes.placed > 0 &&
    PADDING_TOP + HEADER + SPACING + cardGridHeight(swipes.placed, width) + PADDING_BOTTOM - bottom;
  // The Tab and height the sheet showed last. A closing sheet keeps both, so it slides away as it
  // was, and does not grow to the full height or draw an empty grid on its way out.
  const [seen, setSeen] = useState<{ tab: Tab; fit: number } | null>(null);
  if (shown && fitting && (seen?.tab !== shown || seen.fit !== fitting)) {
    setSeen({ tab: shown, fit: fitting });
  }
  const drawn = shown ?? seen?.tab ?? null;
  const fit = fitting || seen?.fit;
  // A closing sheet the person pulled to the full height stays there on its way out.
  const full = drawn !== null && fullFor === drawn.id;
  return (
    <BottomSheet
      isPresented={shown !== null}
      onIsPresentedChange={(presented) => {
        if (presented) return;
        setFullFor(null);
        dismiss();
        commands.closePanes();
      }}
    >
      <Group
        modifiers={[
          presentationDetents(fit ? [{ height: fit }, "large"] : ["large"], {
            // Selected explicitly, so a grid that grows a row takes the new height.
            selection: full || !fit ? "large" : { height: fit },
            onSelectionChange: (detent) =>
              setFullFor(detent === "large" ? (shown?.id ?? null) : null),
          }),
          presentationDragIndicator("visible"),
        ]}
      >
        {drawn &&
          alertsView(
            // A picked-up card grows and drifts past the scroll view's edges; the sheet's own
            // edges clip it, and the sheet has no header for a scrolled card to cross.
            <ScrollView modifiers={[scrollClipDisabled()]}>
              <VStack
                spacing={SPACING}
                modifiers={[padding({ top: PADDING_TOP, bottom: PADDING_BOTTOM })]}
              >
                <ZStack modifiers={[frame({ height: HEADER })]}>
                  <Text
                    modifiers={[
                      font({ textStyle: "headline" }),
                      accessibilityAddTraits(["isHeader"]),
                    ]}
                  >
                    {text.panes}
                  </Text>
                  <HStack modifiers={[padding({ horizontal: SIDE })]}>
                    <Spacer />
                    <Button
                      onPress={onAdd}
                      modifiers={[
                        buttonStyle("glass"),
                        buttonBorderShape("circle"),
                        disabled(!onAdd),
                        accessibilityLabel(text.newPane),
                      ]}
                    >
                      <Image
                        systemName="plus"
                        modifiers={[
                          font({ size: 19, weight: "medium" }),
                          frame({ width: ICON, height: ICON }),
                        ]}
                      />
                    </Button>
                  </HStack>
                </ZStack>
                <CardGrid screens={screens} width={width} swipes={swipes} />
              </VStack>
            </ScrollView>,
          )}
      </Group>
    </BottomSheet>
  );
}
