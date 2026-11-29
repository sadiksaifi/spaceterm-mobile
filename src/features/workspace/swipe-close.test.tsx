import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { useSwipeToClose, type SwipeCard } from "./swipe-close";

const card = (key: string): SwipeCard => ({ key, onClose: jest.fn(), asks: false });

type Props = { cards: SwipeCard[]; scope: string; waiting: string[] };

async function render(initialProps: Props) {
  return renderHook(
    ({ cards, scope, waiting }: Props) =>
      useSwipeToClose(cards, (key) => waiting.includes(key), scope),
    { initialProps },
  );
}

describe("a card whose Tab leaves while it slides", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("is dropped when the grid shows another Workspace, so its view does not carry over", async () => {
    const zsh = card("zsh");
    const { result, rerender } = await render({ cards: [zsh], scope: "a", waiting: ["zsh"] });

    await act(async () => result.current.onSwipe(zsh, 0));
    expect(zsh.onClose).toHaveBeenCalledTimes(1);

    // The person switches Workspaces before the card is off.
    const cargo = card("cargo");
    await rerender({ cards: [cargo], scope: "b", waiting: [] });
    expect(result.current.shown.map((each) => each.key)).toEqual(["cargo"]);

    // Back in the first Workspace, the Machine refused the close: the card is at rest.
    await rerender({ cards: [zsh], scope: "a", waiting: [] });
    expect(result.current.shown.map((each) => each.key)).toEqual(["zsh"]);
    expect(result.current.resetToken("zsh")).toBe(0);
  });

  it("is let go once its slide should have ended, even without onOff", async () => {
    const zsh = card("zsh");
    const { result, rerender } = await render({ cards: [zsh], scope: "a", waiting: ["zsh"] });

    await act(async () => result.current.onSwipe(zsh, 0));
    await rerender({ cards: [], scope: "a", waiting: [] });
    expect(result.current.shown.map((each) => each.key)).toEqual(["zsh"]);

    await act(async () => jest.advanceTimersByTime(1000));
    expect(result.current.shown).toEqual([]);
  });
});
