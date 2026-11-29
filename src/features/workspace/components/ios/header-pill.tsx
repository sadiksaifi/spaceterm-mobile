import { Button, Divider, HStack, Host, Image, Menu, Text, Toggle } from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  accessibilityHint,
  accessibilityLabel,
  buttonStyle,
  disabled,
  font,
  frame,
  glassEffect,
  lineLimit,
  offset,
  padding,
} from "@expo/ui/swift-ui/modifiers";
import { useWindowDimensions } from "react-native";

import { secondary } from "@/shared/ui/ios/modifiers";

import { text } from "../../text";
import type { WorktreeMenu } from "../../worktree-menu";

/** The system's bar buttons: 44 points wide, 16 from the screen's edge. */
const BAR_BUTTON_EDGE = 16 + 44;
/** The least room between the pill and the bar's buttons. */
const CLEARANCE = 28;
/** As tall as the bar's buttons, so the three line up. */
const HEIGHT = 44;
/** The narrowest the pill draws, so a short name does not shrink it to a sliver. */
const MIN_WIDTH = 160;

/**
 * The header's title in a Workspace with Worktrees: the active Worktree's name between the
 * Worktree symbol and a chevron, in the system's inline title style, centered in one glass capsule.
 * The Workspace's name is left out and VoiceOver says it. The capsule fits its line, no narrower
 * than `MIN_WIDTH` and no wider than the room the bar's buttons leave with `CLEARANCE` on either
 * side, where a long name truncates. A tap opens the Worktree menu. While the Machine is not
 * connected, the pill is disabled, as Android's Worktree button is.
 */
export function HeaderPill({ name, menu }: { name: string; menu: WorktreeMenu }) {
  const maxWidth = useWindowDimensions().width - 2 * (BAR_BUTTON_EDGE + CLEARANCE);
  const label = (
    <HStack
      spacing={6}
      modifiers={[
        padding({ horizontal: 16 }),
        // The host's width is the most it proposes, so the name truncates there.
        frame({ minWidth: MIN_WIDTH, minHeight: HEIGHT }),
        // As the pill bar's capsule, and it answers a touch.
        glassEffect({ glass: { variant: "regular", interactive: true }, shape: "capsule" }),
      ]}
    >
      {/* The symbol of Android's Worktree button, as small as the chevron so the name leads. */}
      <Image
        systemName="arrow.triangle.branch"
        modifiers={[
          font({ textStyle: "footnote", weight: "semibold" }),
          secondary,
          accessibilityHidden(true),
        ]}
      />
      <Text modifiers={[font({ textStyle: "headline" }), lineLimit(1)]}>{menu.active.name}</Text>
      <Image
        systemName="chevron.down"
        modifiers={[
          font({ textStyle: "footnote", weight: "semibold" }),
          // Centered by its bounds, the chevron's point sits high against the name.
          offset({ y: 1.5 }),
          secondary,
          accessibilityHidden(true),
        ]}
      />
    </HStack>
  );

  return (
    // A header title that matches its contents gets no size, so the host takes the pill's
    // largest size and centers the capsule in it, as the bar centers a title.
    <Host alignment="center" style={{ width: maxWidth, height: HEIGHT }}>
      <Menu
        label={label}
        modifiers={[
          buttonStyle("plain"),
          disabled(!menu.connected),
          accessibilityLabel(`${name}, ${text.worktree} ${menu.active.name}`),
          accessibilityHint(text.pickWorktreeHint),
        ]}
      >
        {/* The actions come first: they have no check, so they line up with the menu's edge. */}
        <Button
          label={text.newWorktree}
          systemImage="plus"
          onPress={menu.onNewWorktree}
          modifiers={[disabled(!menu.onNewWorktree)]}
        />
        <Button
          label={text.removeWorktree}
          systemImage="trash"
          role="destructive"
          onPress={menu.onRemoveWorktree}
          modifiers={[disabled(!menu.onRemoveWorktree)]}
        />
        <Divider />
        {menu.choices.map((choice) => (
          <Toggle
            key={choice.worktree.path}
            label={choice.worktree.name}
            isOn={choice.active}
            // A choice made as the Machine disconnected can arrive after the disconnected render.
            onIsOnChange={() => menu.connected && menu.onPick(choice)}
          />
        ))}
      </Menu>
    </Host>
  );
}
