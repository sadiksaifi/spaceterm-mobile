import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import type { MachineClient, MachinesSnapshot, PaneScreen } from "@/shared/machines/model";

import {
  FRESH_EVERY,
  FRESH_FOR,
  PREVIEW_EVERY,
  pruneScreens,
  readAhead,
  usePanePreviews,
} from "./use-pane-previews";

/** Machine `machineId`, connected, listing `panes` in one Tab. */
const listing = (machineId: string, panes: string[]): MachinesSnapshot =>
  ({
    starting: false,
    machines: [
      {
        id: machineId,
        name: machineId,
        connection: "connected",
        workspaces: [
          {
            id: "w",
            name: "w",
            directory: "~",
            terminalSessions: 1,
            repository: null,
            tabs: [{ id: "t", name: "t", worktree: null, panes: panes.map((id) => ({ id })) }],
          },
        ],
      },
    ],
  }) as unknown as MachinesSnapshot;

const screen = (text: string, session: PaneScreen["session"] = "live"): PaneScreen => ({
  session,
  columns: 80,
  rows: [
    [
      {
        text,
        cells: [],
        foreground: null,
        background: null,
        inverse: false,
        bold: false,
        faint: false,
        italic: false,
        underline: null,
        underlineColor: null,
        overline: false,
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

  it("reads a Pane with no Terminal Session at the usual pace, and at once when its list changes", async () => {
    const none: PaneScreen = { session: "not-started", columns: 0, rows: [] };
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: none })
      .mockResolvedValueOnce({ a: screen("  ") })
      .mockResolvedValue({ a: screen("$ ") });
    const { result, rerender } = await renderHook(
      ({ told }: { told: string }) =>
        usePanePreviews({ panePreviews }, "mac", ["a"], true, ["a"], told),
      { initialProps: { told: "Terminal" } },
    );
    await act(async () => {});
    expect(result.current.a).toEqual(none);
    // Nothing starts its Session: no read soon.
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY * 4);
    });
    expect(panePreviews).toHaveBeenCalledTimes(1);

    // The Machine lists it by its shell's name: its Session started.
    await rerender({ told: "zsh" });
    await act(async () => {});
    expect(panePreviews).toHaveBeenCalledTimes(2);
    // Live and blank, as a shell starting: the Pane keeps saying what it said, and is read again
    // soon.
    expect(result.current.a).toEqual(none);
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY);
    });
    expect(panePreviews).toHaveBeenCalledTimes(3);
    expect(result.current.a).toEqual(screen("$ "));
  });

  it("shows the empty screen of a Terminal Session that started and writes nothing", async () => {
    const ended: PaneScreen = { session: "ended", columns: 0, rows: [] };
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValueOnce({ a: ended }).mockResolvedValue({ a: screen("") });
    const { result, rerender } = await renderHook(
      ({ told }: { told: string }) =>
        usePanePreviews({ panePreviews }, "quiet", ["a"], true, ["a"], told),
      { initialProps: { told: "Terminal" } },
    );
    await act(async () => {});
    await rerender({ told: "sleep" });
    await act(async () => {});
    // It keeps saying its Session ended while the new one may still write its first text.
    for (let waited = FRESH_EVERY; waited < FRESH_FOR; waited += FRESH_EVERY) {
      await act(async () => {
        jest.advanceTimersByTime(FRESH_EVERY);
      });
      expect(result.current.a).toEqual(ended);
    }
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(result.current.a).toEqual(screen(""));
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
    const getSnapshot = () => listing("ahead", ["x", "y"]);
    await act(async () => readAhead({ panePreviews, getSnapshot }, "ahead", ["x"]));

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "ahead", ["x"], true),
    );
    expect(result.current).toEqual({ x: screen("x0") });
  });

  it("keeps what a Pane said through a read ahead of its starting shell, by one clock", async () => {
    const none: PaneScreen = { session: "not-started", columns: 0, rows: [] };
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValueOnce({ x: none }).mockResolvedValue({ x: screen("") });
    const getSnapshot = () => listing("starting", ["x"]);
    await act(async () => readAhead({ panePreviews, getSnapshot }, "starting", ["x"]));
    // Its shell starts, and the sheet reads the Workspace ahead again: live, with no text yet.
    await act(async () => readAhead({ panePreviews, getSnapshot }, "starting", ["x"]));
    await act(async () => {
      jest.advanceTimersByTime(FRESH_FOR - FRESH_EVERY * 2);
    });

    // The Workspace shows: its Pane still says what it said, and its own read keeps that.
    const { result, rerender } = await renderHook(
      ({ told }: { told: string }) =>
        usePanePreviews({ panePreviews }, "starting", ["x"], true, ["x"], told),
      { initialProps: { told: "Terminal" } },
    );
    expect(result.current.x).toEqual(none);
    await act(async () => {});
    expect(result.current.x).toEqual(none);
    // The reads start over, which does not start the clock again: the empty screen shows once
    // the time is up from the first empty read.
    await rerender({ told: "zsh" });
    await act(async () => {});
    expect(result.current.x).toEqual(none);
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY * 2);
    });
    expect(result.current.x).toEqual(screen(""));
  });

  it("lets a read ahead that answers late neither show its screen nor start the clock again", async () => {
    const ended: PaneScreen = { session: "ended", columns: 0, rows: [] };
    const getSnapshot = () => listing("late-ahead", ["x"]);
    const first = jest.fn<MachineClient["panePreviews"]>().mockResolvedValue({ x: ended });
    await act(async () => readAhead({ panePreviews: first, getSnapshot }, "late-ahead", ["x"]));
    // The sheet reads the Workspace ahead again, before the Session starts again: it answers late.
    let answerLate: (screens: Record<string, PaneScreen>) => void = () => {};
    const slow = jest.fn<MachineClient["panePreviews"]>(
      () => new Promise((resolve) => (answerLate = resolve)),
    );
    const late = readAhead({ panePreviews: slow, getSnapshot }, "late-ahead", ["x"]);

    // The Workspace shows, and its own reads find the Session live and empty.
    const panePreviews = jest.fn<MachineClient["panePreviews"]>().mockResolvedValue({
      x: screen(""),
    });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "late-ahead", ["x"], true),
    );
    await act(async () => {});
    expect(result.current.x).toEqual(ended);
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY * 5);
    });
    await act(async () => {
      answerLate({ x: ended });
      await late;
    });
    // The time is up from the first empty read, whatever the late answer said.
    await act(async () => {
      jest.advanceTimersByTime(FRESH_FOR - FRESH_EVERY * 5 - 1);
    });
    expect(result.current.x).toEqual(ended);
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY + 1);
    });
    expect(result.current.x).toEqual(screen(""));
  });

  it.each([
    ["a Pane its Machine no longer lists", listing("closed", ["y"])],
    ["a Machine no longer paired", { starting: false, machines: [] }],
  ])("forgets a screen read ahead of %s", async (_case, next) => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ x: screen("x0") })
      .mockImplementation(() => new Promise(() => {}));
    const getSnapshot = () => listing("closed", ["x"]);
    await act(async () => readAhead({ panePreviews, getSnapshot }, "closed", ["x"]));
    pruneScreens(next);

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "closed", ["x"], true),
    );
    expect(result.current).toEqual({});
  });

  it("keeps no screen read ahead that arrives after its Pane closed", async () => {
    let answer: (screens: Record<string, PaneScreen>) => void = () => {};
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockImplementation(() => new Promise(() => {}));
    let snapshot = listing("late", ["x"]);
    const read = readAhead({ panePreviews, getSnapshot: () => snapshot }, "late", ["x"]);
    snapshot = listing("late", ["y"]);
    pruneScreens(snapshot);
    await act(async () => {
      answer({ x: screen("x0") });
      await read;
    });

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "late", ["x"], true),
    );
    expect(result.current).toEqual({});
  });
});
