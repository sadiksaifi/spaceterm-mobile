import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { noScreen } from "@/shared/machines/model";
import type { TerminalColors } from "@/shared/preferences/model";

import { PaneSnapshot } from "./pane-snapshot";

// Compose's views, as plain views: a line of text keeps the props it was given, and the column
// its padding.
jest.mock("@expo/ui/jetpack-compose", () => {
  const { Text, View } = jest.requireActual<typeof import("react-native")>("react-native");
  const Pass = ({ children }: { children?: ReactNode }) => <View>{children}</View>;
  const Column = ({ children, modifiers }: { children?: ReactNode; modifiers?: unknown[] }) => (
    <View testID="state" {...{ padding: modifiers?.find((each) => Array.isArray(each)) }}>
      {children}
    </View>
  );
  return { Box: Pass, Column, Text };
});
jest.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  align: () => ({}),
  background: () => ({}),
  fillMaxSize: () => ({}),
  padding: (start: number, top: number, end: number, bottom: number) => [start, top, end, bottom],
  semantics: () => ({}),
}));
jest.mock("@/modules/compose-modifiers", () => ({ hiddenFromAccessibility: () => ({}) }));
jest.mock("@/modules/terminal/jetpack-compose", () => ({ TerminalSnapshot: () => null }));
jest.mock("@/shared/theme/colors", () => ({ useColors: () => ({ background: "#ffffff" }) }));
jest.mock("../../terminal", () => ({ useTerminalFontSize: () => 13 }));

const terminal = { foreground: "#242424", background: "#ffffff" } as TerminalColors;

describe("an ended Pane's tile on Android", () => {
  it("keeps the state's name whole and ends its cause in an ellipsis where the tile ends", async () => {
    await render(
      <PaneSnapshot
        screen={noScreen("ended", { kind: "end-all-sessions" })}
        terminal={terminal}
        hidden
      />,
    );
    expect(screen.getByText(/^Terminal Session ended$/i).props.overflow).toBeUndefined();
    expect(screen.getByText(/^End All Sessions ended this Pane/).props.overflow).toBe("ellipsis");
  });

  it("keeps the state clear of what lies over the tile's top, and in the middle", async () => {
    await render(
      <PaneSnapshot
        screen={noScreen("ended", { kind: "end-all-sessions" })}
        terminal={terminal}
        hidden
        clear={38}
      />,
    );
    const [, top, , bottom] = screen.getByTestId("state").props.padding as number[];
    expect([top, bottom]).toEqual([38, 38]);
  });
});
