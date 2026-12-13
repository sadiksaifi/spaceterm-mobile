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
    return { revision: 0, standard: 20, lines: titles.map(() => ({ height: 20, above: 0 })) };
  },
  textSizeRevision: () => 0,
  addTextSizeListener: () => ({ remove: () => {} }),
}));

it("measures each name at the width it shows in, inside the tile's sides", async () => {
  const Probe = ({ width }: { width: number }) => {
    usePaneNameBand([{ name: "logs", width }]);
    return null;
  };
  await render(<Probe width={370} />);
  expect(mockAsked.at(-1)).toEqual([{ text: "logs", width: 362 }]);

  // A tile of another width cuts the name elsewhere, which can take a line of another height.
  await act(async () => screen.rerender(<Probe width={200} />));
  expect(mockAsked.at(-1)).toEqual([{ text: "logs", width: 192 }]);
});
