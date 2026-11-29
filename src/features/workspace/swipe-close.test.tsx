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

describe("a second swipe of a card whose close the Machine refused", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("keeps its own fallback, so its card stays until it is off", async () => {
    const zsh = card("zsh");
    const { result, rerender } = await render({ cards: [zsh], scope: "a", waiting: ["zsh"] });

    await act(async () => result.current.onSwipe(zsh, 0));
    // The Machine refuses the close 100 ms in, and the card comes back.
    await act(async () => jest.advanceTimersByTime(100));
    await rerender({ cards: [zsh], scope: "a", waiting: [] });
    expect(result.current.resetToken("zsh")).toBe(1);

    // The person swipes it again 300 ms in.
    await act(async () => jest.advanceTimersByTime(200));
    await rerender({ cards: [zsh], scope: "a", waiting: ["zsh"] });
    await act(async () => result.current.onSwipe(zsh, 0));

    // The first swipe's fallback runs at 1000 ms; the Machine removes the Tab at 1150 ms.
    await act(async () => jest.advanceTimersByTime(850));
    await rerender({ cards: [], scope: "a", waiting: [] });
    expect(result.current.shown.map((each) => each.key)).toEqual(["zsh"]);

    // The second swipe's fallback runs at 1300 ms.
    await act(async () => jest.advanceTimersByTime(150));
    expect(result.current.shown).toEqual([]);
  });

  it("is let go at onOff", async () => {
    const zsh = card("zsh");
    const { result, rerender } = await render({ cards: [zsh], scope: "a", waiting: ["zsh"] });

    await act(async () => result.current.onSwipe(zsh, 0));
    await rerender({ cards: [zsh], scope: "a", waiting: [] });
    await act(async () => jest.advanceTimersByTime(300));
    await rerender({ cards: [zsh], scope: "a", waiting: ["zsh"] });
    await act(async () => result.current.onSwipe(zsh, 0));
    await rerender({ cards: [], scope: "a", waiting: [] });

    await act(async () => result.current.onOff("zsh"));
    expect(result.current.shown).toEqual([]);
  });
});
