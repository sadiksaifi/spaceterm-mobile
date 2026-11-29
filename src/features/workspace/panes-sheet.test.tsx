import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { useState } from "react";

import type { Pane, Tab } from "@/shared/machines/model";

import { usePanesSheet } from "./panes-sheet";
import type { SwipeCard } from "./swipe-close";

const pane = (id: string): Pane => ({
  id,
  name: id,
  source: null,
  side: "right",
  running: false,
  controlledElsewhere: false,
});
const tabOf = (...panes: string[]): Tab => ({
  id: "t",
  name: panes[0],
  worktree: null,
  panes: panes.map(pane),
});
const cardsOf = (tab: Tab | null, asks = false): SwipeCard[] =>
  (tab?.panes ?? []).map((each) => ({ key: each.id, onClose: jest.fn(), asks }));

type Props = { tab: Tab | null; within: string | null; waiting: string[]; asks?: boolean };

/** The sheet as the screen gives it its Tab: `closePanes` stops showing the Tab, as the commands do. */
async function render(initialProps: Props) {
  const closePanes = jest.fn();
  const newPane = jest.fn();
  const view = await renderHook(
    ({ tab, within, waiting, asks }: Props) => {
      const [open, setOpen] = useState(true);
      const shownTab = open ? tab : null;
      const close = () => {
        closePanes();
        setOpen(false);
      };
      const sheet = usePanesSheet(
        shownTab,
        cardsOf(shownTab, asks),
        { closing: (key) => waiting.includes(key), closePanes: close, newPane },
        within,
      );
      return { ...sheet, closePanes: close };
    },
    { initialProps },
  );
  return { ...view, closePanes, newPane };
}

describe("the Panes sheet", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("closes as the card of its last idle Pane leaves, without waiting for the Machine", async () => {
    const tab = tabOf("zsh");
    const { result, closePanes } = await render({ tab, within: "w", waiting: ["zsh", "t"] });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    expect(result.current.shown).toBe(tab);

    // The Machine has not answered; the Tab is still listed.
    await act(async () => result.current.swipes.onOff("zsh"));
    expect(closePanes).toHaveBeenCalledTimes(1);
    expect(result.current.shown).toBeNull();
  });

  it("keeps the Tab the Machine removed until the card of its last Pane is off", async () => {
    const tab = tabOf("zsh");
    const { result, rerender } = await render({ tab, within: "w", waiting: ["zsh", "t"] });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    await rerender({ tab: null, within: "w", waiting: [] });
    expect(result.current.shown).toBe(tab);
    expect(result.current.swipes.shown.map((each) => each.key)).toEqual(["zsh"]);

    await act(async () => result.current.swipes.onOff("zsh"));
    expect(result.current.shown).toBeNull();
    expect(result.current.swipes.shown).toEqual([]);
  });

  it("lets the removed Tab go after the fallback when the card never reports onOff", async () => {
    const tab = tabOf("zsh");
    const { result, rerender } = await render({ tab, within: "w", waiting: ["zsh", "t"] });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    await rerender({ tab: null, within: "w", waiting: [] });
    await act(async () => jest.advanceTimersByTime(999));
    expect(result.current.shown).toBe(tab);

    await act(async () => jest.advanceTimersByTime(1));
    expect(result.current.shown).toBeNull();
  });

  it("stays open after the card of a last Pane whose close asks", async () => {
    const tab = tabOf("expo");
    const { result, closePanes } = await render({
      tab,
      within: "w",
      waiting: ["expo"],
      asks: true,
    });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    await act(async () => result.current.swipes.onOff("expo"));
    expect(closePanes).not.toHaveBeenCalled();
    expect(result.current.shown).toBe(tab);
  });

  it("stays open after the card of a Pane that is not the last", async () => {
    const tab = tabOf("zsh", "cargo");
    const { result, closePanes } = await render({ tab, within: "w", waiting: ["zsh"] });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    await act(async () => result.current.swipes.onOff("zsh"));
    expect(closePanes).not.toHaveBeenCalled();
    expect(result.current.shown).toBe(tab);
  });

  it("sends New Pane for its Tab while listed, and nothing once the Machine removed it", async () => {
    const tab = tabOf("zsh");
    const { result, rerender, newPane } = await render({
      tab,
      within: "w",
      waiting: ["zsh", "t"],
    });

    await act(async () => result.current.onAdd?.());
    expect(newPane).toHaveBeenCalledWith(tab);
    newPane.mockClear();

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    await rerender({ tab: null, within: "w", waiting: [] });
    expect(result.current.shown).toBe(tab);
    expect(result.current.onAdd).toBeUndefined();
    await act(async () => result.current.onAdd?.());
    expect(newPane).not.toHaveBeenCalled();
  });

  it("closes at once when the screen shows another Workspace mid-slide", async () => {
    const tab = tabOf("zsh", "cargo");
    const { result, rerender } = await render({ tab, within: "w", waiting: ["zsh"] });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    await rerender({ tab: null, within: "v", waiting: [] });
    expect(result.current.shown).toBeNull();
    expect(result.current.swipes.shown).toEqual([]);

    // Back in the first Workspace, nothing of the swipe is kept.
    await rerender({ tab: null, within: "w", waiting: [] });
    expect(result.current.shown).toBeNull();
  });

  it("closes at once when the Machine disconnects mid-slide", async () => {
    const tab = tabOf("zsh", "cargo");
    const { result, rerender } = await render({ tab, within: "w", waiting: ["zsh"] });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    await rerender({ tab: null, within: null, waiting: [] });
    expect(result.current.shown).toBeNull();
    expect(result.current.swipes.shown).toEqual([]);
  });

  it("closes at once when the person dismisses it mid-slide", async () => {
    const tab = tabOf("zsh", "cargo");
    const { result } = await render({ tab, within: "w", waiting: ["zsh"] });

    await act(async () => result.current.swipes.onSwipe(result.current.swipes.shown[0], 0));
    // The sheet drops its Tab and asks to close its Panes in the same event.
    await act(async () => {
      result.current.dismiss();
      result.current.closePanes();
    });
    expect(result.current.shown).toBeNull();
    expect(result.current.swipes.shown).toEqual([]);
  });

  it("closes at once when its Tab leaves with no card sliding", async () => {
    const { result, rerender } = await render({ tab: tabOf("zsh"), within: "w", waiting: [] });

    await rerender({ tab: null, within: "w", waiting: [] });
    expect(result.current.shown).toBeNull();
  });
});
