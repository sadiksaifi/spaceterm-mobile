import collapseIcon from "@expo/material-symbols/keyboard_arrow_up.xml";
import expandIcon from "@expo/material-symbols/keyboard_arrow_down.xml";
import { Column, Icon, Row, Surface, Text } from "@expo/ui/jetpack-compose";
import {
  clickable,
  clip,
  fillMaxWidth,
  padding,
  Shapes,
  weight,
} from "@expo/ui/jetpack-compose/modifiers";

import { useColors } from "@/shared/theme/colors";
import { groupedCorners } from "@/shared/ui/android/grouped";

import { text } from "../../text";

/**
 * A Group's segment: its name over how many Workspaces it holds, in the type of a Workspace row,
 * with the icon that expands or collapses it. A tap anywhere on it does that.
 */
export function GroupRowView({
  name,
  members,
  expanded,
  first,
  last,
  onToggle,
}: {
  name: string;
  members: number;
  expanded: boolean;
  first: boolean;
  last: boolean;
  onToggle: () => void;
}) {
  const colors = useColors();
  return (
    <Surface
      color={colors.groupedRow}
      contentColor={colors.text}
      modifiers={[
        fillMaxWidth(),
        clip(Shapes.RoundedCorner(groupedCorners(first, last))),
        clickable(onToggle),
      ]}
    >
      <Row
        verticalAlignment="center"
        horizontalArrangement={{ spacedBy: 12 }}
        modifiers={[fillMaxWidth(), padding(16, 12, 16, 12)]}
      >
        <Column verticalArrangement={{ spacedBy: 2 }} modifiers={[weight(1)]}>
          <Text maxLines={1} overflow="ellipsis" style={{ typography: "bodyLarge" }}>
            {name}
          </Text>
          <Text
            maxLines={1}
            overflow="ellipsis"
            style={{ typography: "bodyMedium" }}
            color={colors.secondaryText}
          >
            {text.members(members)}
          </Text>
        </Column>
        <Icon
          source={expanded ? collapseIcon : expandIcon}
          tint={colors.secondaryText}
          contentDescription={expanded ? text.collapse : text.expand}
        />
      </Row>
    </Surface>
  );
}
