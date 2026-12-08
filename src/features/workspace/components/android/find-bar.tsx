import backIcon from "@expo/material-symbols/arrow_back.xml";
import clearIcon from "@expo/material-symbols/close.xml";
import downIcon from "@expo/material-symbols/keyboard_arrow_down.xml";
import upIcon from "@expo/material-symbols/keyboard_arrow_up.xml";
import {
  BasicTextField,
  Box,
  Icon,
  IconButton,
  Row,
  Text,
  TopAppBar,
  useMaterialColors,
  type BasicTextFieldRef,
} from "@expo/ui/jetpack-compose";
import { fillMaxWidth, semantics, weight } from "@expo/ui/jetpack-compose/modifiers";
import { useRef, useState } from "react";
import type { ColorValue } from "react-native";

import { keyShortcuts, type KeyShortcut } from "@/modules/compose-modifiers";

import type { TerminalFinding } from "../../frame-model";
import { text } from "../../text";

/**
 * Escape closes Find, as on iOS. Enter and Ctrl-G step to the next match and, with Shift, to the
 * previous one, as in Chrome's find in page on Android, where Command-G's Meta-G never reaches
 * the app. Ctrl-G is the field's, not the terminal's.
 */
const SHORTCUTS: readonly KeyShortcut<"close" | "next" | "previous">[] = [
  { name: "close", key: "ESCAPE" },
  { name: "next", key: "ENTER" },
  { name: "previous", key: "ENTER", shift: true },
  { name: "next", key: "G", ctrl: true },
  { name: "previous", key: "G", ctrl: true, shift: true },
];

/**
 * Terminal Find in the top app bar, as a find in a page is on Android: Close Find, the query with
 * the keyboard up for it and what it found, Clear text once there is a query, then Find Previous
 * and Find Next. The keyboard's Search key finds the next match, as Return does on iOS, and a
 * hardware keyboard has the shortcuts above.
 */
export function FindBar({
  finding,
  background,
}: {
  finding: TerminalFinding;
  background: ColorValue;
}) {
  const material = useMaterialColors();
  const field = useRef<BasicTextFieldRef>(null);
  const [query, setQuery] = useState("");
  const any = query !== "" && finding.matches > 0;
  const changed = (next: string) => {
    setQuery(next);
    finding.query(next);
  };
  return (
    <TopAppBar colors={{ containerColor: background }}>
      <TopAppBar.NavigationIcon>
        <IconButton onClick={finding.close}>
          <Icon source={backIcon} contentDescription={text.closeFind} />
        </IconButton>
      </TopAppBar.NavigationIcon>
      <TopAppBar.Title>
        <Row verticalAlignment="center" modifiers={[fillMaxWidth()]}>
          <BasicTextField
            ref={field}
            autoFocus
            singleLine
            cursorColor={material.primary}
            textStyle={{ color: material.onSurface, fontSize: 16 }}
            keyboardOptions={{ autoCorrectEnabled: false, imeAction: "search" }}
            keyboardActions={{ onSearch: () => any && finding.step("next") }}
            onValueChange={changed}
            modifiers={[
              weight(1),
              semantics({ contentDescription: text.find }),
              keyShortcuts(SHORTCUTS, (shortcut) => {
                if (shortcut === "close") finding.close();
                else if (any) finding.step(shortcut);
              }),
            ]}
          >
            <BasicTextField.DecorationBox>
              <Box contentAlignment="centerStart">
                <BasicTextField.Placeholder>
                  <Text color={material.onSurfaceVariant} style={{ typography: "bodyLarge" }}>
                    {text.find}
                  </Text>
                </BasicTextField.Placeholder>
                <BasicTextField.InnerTextField />
              </Box>
            </BasicTextField.DecorationBox>
          </BasicTextField>
          {query !== "" && (
            <Text color={material.onSurfaceVariant} style={{ typography: "bodyMedium" }}>
              {text.findResults(finding.matches, finding.current)}
            </Text>
          )}
          {query !== "" && (
            <IconButton
              onClick={() => {
                void field.current?.clear();
                changed("");
              }}
            >
              <Icon source={clearIcon} contentDescription={text.clearText} />
            </IconButton>
          )}
        </Row>
      </TopAppBar.Title>
      <TopAppBar.Actions>
        <IconButton enabled={any} onClick={() => finding.step("previous")}>
          <Icon source={upIcon} contentDescription={text.findPrevious} />
        </IconButton>
        <IconButton enabled={any} onClick={() => finding.step("next")}>
          <Icon source={downIcon} contentDescription={text.findNext} />
        </IconButton>
      </TopAppBar.Actions>
    </TopAppBar>
  );
}
