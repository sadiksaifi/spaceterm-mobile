import addIcon from "@expo/material-symbols/add.xml";
import dropDownIcon from "@expo/material-symbols/arrow_drop_down.xml";
import checkIcon from "@expo/material-symbols/check.xml";
import deleteIcon from "@expo/material-symbols/delete.xml";
import branchIcon from "@expo/material-symbols/graph_1.xml";
import {
  DropdownMenu,
  DropdownMenuItem,
  FilledTonalButton,
  HorizontalDivider,
  Icon,
  Text,
  useMaterialColors,
} from "@expo/ui/jetpack-compose";
import {
  background,
  clip,
  defaultMinSize,
  padding,
  semantics,
  Shapes,
} from "@expo/ui/jetpack-compose/modifiers";
import { useState } from "react";

import { hiddenFromAccessibility, shrinkToFit } from "@/modules/compose-modifiers";

import { text } from "../../text";
import type { WorktreeMenu } from "../../worktree-menu";

const MENU_CORNER = 16;
const MENU_ELEVATION = 3;
const MENU_WIDTH = 220;
/** The active Worktree's band, inset 4 dp in the menu. */
const BAND_CORNER = 12;
/** Material's small icon in a button, which keeps the name leading. */
const SYMBOL = 18;
/** The arrow's glyph draws inside its box, so the box sits close to the button's end. */
const PADDING = { start: 16, top: 0, end: 8, bottom: 0 };

/**
 * The top app bar's title in a Workspace with Worktrees: a tonal button with the Worktree symbol,
 * the active Worktree's name in the title's type, and a dropdown arrow. It sits where Material puts
 * a title, at the start, and fits its name up to the room the bar leaves, where a long name
 * truncates. The Workspace's name is left out, and TalkBack says it. A tap opens the Worktree menu:
 * New Worktree and Remove Worktree, then the Worktrees with the active one filled. No item is red.
 * While the Machine is not connected, the button is disabled.
 */
export function HeaderTitle({ name, menu }: { name: string; menu: WorktreeMenu }) {
  const [expanded, setExpanded] = useState(false);
  const material = useMaterialColors();
  const { connected, choices, onPick, onNewWorktree, onRemoveWorktree } = menu;
  // A Machine that disconnects while the menu is open closes it.
  if (expanded && !connected) setExpanded(false);

  const run = (onPress: (() => void) | undefined) => () => {
    setExpanded(false);
    onPress?.();
  };

  return (
    <DropdownMenu
      expanded={expanded}
      onDismissRequest={() => setExpanded(false)}
      color={material.surfaceContainerHigh}
      cornerRadius={MENU_CORNER}
      shadowElevation={MENU_ELEVATION}
    >
      <DropdownMenu.Trigger>
        <FilledTonalButton
          enabled={connected}
          onClick={() => setExpanded(true)}
          // The bar's buttons take this fill, so the title reads as one of its controls.
          colors={{
            containerColor: material.surfaceContainerHigh,
            contentColor: material.onSurface,
          }}
          contentPadding={PADDING}
          modifiers={[
            semantics({
              contentDescription: `${name}, ${text.worktree} ${menu.active.name}. ${text.pickWorktreeHint}`,
            }),
          ]}
        >
          <Icon source={branchIcon} size={SYMBOL} contentDescription={undefined} />
          <Text
            maxLines={1}
            overflow="ellipsis"
            style={{ typography: "titleLarge" }}
            // The button's description says the name with the Workspace's.
            modifiers={[padding(8, 0, 0, 0), shrinkToFit(), hiddenFromAccessibility()]}
          >
            {menu.active.name}
          </Text>
          <Icon source={dropDownIcon} contentDescription={undefined} />
        </FilledTonalButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Items>
        <DropdownMenuItem
          enabled={!!onNewWorktree}
          modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
          onClick={run(onNewWorktree)}
        >
          <DropdownMenuItem.LeadingIcon>
            <Icon source={addIcon} contentDescription={undefined} />
          </DropdownMenuItem.LeadingIcon>
          <DropdownMenuItem.Text>
            <Text>{text.newWorktree}</Text>
          </DropdownMenuItem.Text>
        </DropdownMenuItem>
        <DropdownMenuItem
          enabled={!!onRemoveWorktree}
          modifiers={[defaultMinSize({ minWidth: MENU_WIDTH })]}
          onClick={run(onRemoveWorktree)}
        >
          <DropdownMenuItem.LeadingIcon>
            <Icon source={deleteIcon} contentDescription={undefined} />
          </DropdownMenuItem.LeadingIcon>
          <DropdownMenuItem.Text>
            <Text>{text.removeWorktree}</Text>
          </DropdownMenuItem.Text>
        </DropdownMenuItem>
        <HorizontalDivider modifiers={[padding(0, 8, 0, 8)]} />
        {choices.map((choice) => (
          <DropdownMenuItem
            key={choice.worktree.path}
            enabled={connected}
            modifiers={[
              defaultMinSize({ minWidth: MENU_WIDTH }),
              padding(4, 0, 4, 0),
              ...(choice.active
                ? [clip(Shapes.RoundedCorner(BAND_CORNER)), background(material.primaryContainer)]
                : []),
            ]}
            // The popup stays on screen while it closes, so a tap can land after a disconnect.
            onClick={run(connected ? () => onPick(choice) : undefined)}
          >
            {choice.active && (
              <DropdownMenuItem.LeadingIcon>
                <Icon
                  source={checkIcon}
                  tint={material.onPrimaryContainer}
                  contentDescription={text.selected}
                />
              </DropdownMenuItem.LeadingIcon>
            )}
            <DropdownMenuItem.Text>
              <Text color={choice.active ? material.onPrimaryContainer : undefined}>
                {choice.worktree.name}
              </Text>
            </DropdownMenuItem.Text>
          </DropdownMenuItem>
        ))}
      </DropdownMenu.Items>
    </DropdownMenu>
  );
}
