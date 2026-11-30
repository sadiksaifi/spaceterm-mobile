import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import type { MachineClient, PaneScreen } from "@/shared/machines/model";

import {
  FRESH_EVERY,
  FRESH_FOR,
  PREVIEW_EVERY,
  readAhead,
  usePanePreviews,
} from "./use-pane-previews";

const screen = (text: string): PaneScreen => ({
  rows: [
    [
      {
        text,
        foreground: null,
        background: null,
        inverse: false,
        bold: false,
        faint: false,
        italic: false,
        underline: false,
        strikethrough: false,
      },
    ],
  ],
});

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe("Pane previews", () => {
  it("reads the screens again while reading, keeping one a read leaves out", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1"), b: screen("b1") })
      .mockResolvedValueOnce({ a: screen("a2") });
    const { result, rerender } = await renderHook(
      ({ reading }: { reading: boolean }) =>
        usePanePreviews({ panePreviews }, "mac", ["a", "b"], reading),
      { initialProps: { reading: true } },
    );
    await act(async () => {});
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1") });

    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(panePreviews).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual({ a: screen("a2"), b: screen("b1") });

    await rerender({ reading: false });
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY * 3);
    });
    expect(panePreviews).toHaveBeenCalledTimes(2);
  });

  it("reads a new Pane's blank screen again soon, until its text shows", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1") })
      .mockResolvedValueOnce({ a: screen("a1"), b: screen("  ") })
      .mockResolvedValueOnce({ a: screen("a1") })
      .mockResolvedValue({ a: screen("a1"), b: screen("$ ") });
    const { result, rerender } = await renderHook(
      ({ panes }: { panes: string[] }) => usePanePreviews({ panePreviews }, "mac", panes, true),
      { initialProps: { panes: ["a"] } },
    );
    await act(async () => {});
    // A Pane with text is read at the usual pace.
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY);
    });
    expect(panePreviews).toHaveBeenCalledTimes(1);

    await rerender({ panes: ["a", "b"] });
    await act(async () => {});
    expect(panePreviews).toHaveBeenCalledTimes(2);
    // Blank, then left out of a read: read again soon each time.
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY);
    });
    expect(panePreviews).toHaveBeenCalledTimes(3);
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY);
    });
    expect(panePreviews).toHaveBeenCalledTimes(4);
    expect(result.current.b).toEqual(screen("$ "));
    // Its text has shown: back to the usual pace.
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY - 1);
    });
    expect(panePreviews).toHaveBeenCalledTimes(4);
  });

  it("stops reading a blank screen soon once the Panes have stood a while", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValue({ a: screen("") });
    await renderHook(() => usePanePreviews({ panePreviews }, "mac", ["a"], true));
    for (let waited = 0; waited < FRESH_FOR; waited += FRESH_EVERY) {
      await act(async () => {
        jest.advanceTimersByTime(FRESH_EVERY);
      });
    }
    expect(panePreviews.mock.calls.length).toBeGreaterThan(FRESH_FOR / FRESH_EVERY / 2);
    const reads = panePreviews.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY * 2);
    });
    expect(panePreviews).toHaveBeenCalledTimes(reads);
  });

  it("starts a read only once the one under way answers", async () => {
    let answer: (screens: Record<string, PaneScreen>) => void = () => {};
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ c: screen("c1") });
    const { result, rerender } = await renderHook(
      ({ panes }: { panes: string[] }) => usePanePreviews({ panePreviews }, "mac", panes, true),
      { initialProps: { panes: ["a"] } },
    );

    await rerender({ panes: ["c"] });
    expect(panePreviews).toHaveBeenCalledTimes(1);

    await act(async () => answer({ a: screen("a1") }));
    expect(panePreviews).toHaveBeenLastCalledWith("mac", ["c"]);
    expect(result.current).toEqual({ c: screen("c1") });
  });

  it("keeps every listed Pane's screen, so a Tab shown again has its screens at once", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1"), b: screen("b1") })
      .mockImplementation(() => new Promise(() => {}));
    const listed = ["a", "b"];
    const { result, rerender } = await renderHook(
      ({ panes }: { panes: string[] }) =>
        usePanePreviews({ panePreviews }, "mac", panes, true, listed),
      { initialProps: { panes: ["a"] } },
    );
    await act(async () => {});
    // The first read also reads the listed Panes with no screen yet.
    expect(panePreviews).toHaveBeenLastCalledWith("mac", ["a", "b"]);

    await rerender({ panes: ["b"] });
    expect(panePreviews).toHaveBeenLastCalledWith("mac", ["b"]);
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1") });
  });

  it("lets go of the screen of a Pane no longer listed", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValueOnce({ a: screen("a1"), b: screen("b1") });
    const { result, rerender } = await renderHook(
      ({ listed }: { listed: string[] }) =>
        usePanePreviews({ panePreviews }, "mac", ["a"], true, listed),
      { initialProps: { listed: ["a", "b"] } },
    );
    await act(async () => {});
    await rerender({ listed: ["a"] });
    expect(result.current).toEqual({ a: screen("a1") });
  });

  it("shows a screen read ahead until the Pane's own first read answers", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ x: screen("x0") })
      .mockImplementation(() => new Promise(() => {}));
    await act(async () => readAhead({ panePreviews }, "ahead", ["x"], ["x", "y"]));

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "ahead", ["x"], true),
    );
    expect(result.current).toEqual({ x: screen("x0") });
  });

  it("forgets a screen read ahead of a Pane its Machine no longer lists", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ x: screen("x0") })
      .mockImplementation(() => new Promise(() => {}));
    await act(async () => readAhead({ panePreviews }, "closed", ["x"], ["x"]));
    await act(async () => readAhead({ panePreviews }, "closed", [], ["y"]));

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "closed", ["x"], true),
    );
    expect(result.current).toEqual({});
  });
});
