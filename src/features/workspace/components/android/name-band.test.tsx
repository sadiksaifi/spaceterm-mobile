import { expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react-native";

import type { Title } from "@/modules/text-metrics";

import { usePaneNameBand } from "../../pane-name.android";

// Compose's measure as the native module gives it, each title's line 20 dp high, with every title
// it was asked for kept in `mockAsked`.
const mockAsked: Title[][] = [];
jest.mock("@/modules/text-metrics", () => ({
  measureCompose: (_typography: string, titles: readonly Title[]) => {
    mockAsked.push([...titles]);
    return { revision: 0, standard: 20, lines: titles.map(() => ({ height: 20, lineHeight: 20 })) };
  },
  textSizeRevision: () => 0,
  addTextSizeListener: () => ({ remove: () => {} }),
}));

it("measures each name at the width it shows in, between the shell's edge and Close", async () => {
  const Probe = ({ width }: { width: number }) => {
    usePaneNameBand([{ name: "logs", width }]);
    return null;
  };
  await render(<Probe width={370} />);
  expect(mockAsked.at(-1)).toEqual([{ text: "logs", width: 318 }]);

  // A tile of another width cuts the name elsewhere, which can take a line of another height.
  await act(async () => screen.rerender(<Probe width={200} />));
  expect(mockAsked.at(-1)).toEqual([{ text: "logs", width: 148 }]);
});

it("measures nothing again for the names it shows, however many, as the canvas and cards both ask", async () => {
  // About 200 Panes stacked: the canvas and the cards' sizing each ask for every name, at widths
  // of their own, more names than are kept of those no longer shown.
  const panes = Array.from({ length: 200 }, (_, index) => `pane ${index}`);
  mockAsked.length = 0;
  const Probe = ({ width }: { width: number }) => {
    usePaneNameBand(panes.map((name) => ({ name, width })));
    return null;
  };
  // Each render of the two renders both again, as a render of the Workspace does.
  const Both = () => (
    <>
      <Probe width={370} />
      <Probe width={402} />
    </>
  );
  await render(<Both />);
  expect(mockAsked.flat()).toHaveLength(400);
  mockAsked.length = 0;

  for (let renders = 0; renders < 3; renders += 1) {
    await act(async () => screen.rerender(<Both />));
  }
  expect(mockAsked).toEqual([]);
});
