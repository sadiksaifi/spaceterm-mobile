import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import {
  noScreen,
  type MachineClient,
  type MachinesSnapshot,
  type PaneRead,
  type PaneScreen,
} from "@/shared/machines/model";

import {
  FRESH_EVERY,
  FRESH_FOR,
  PREVIEW_EVERY,
  pruneScreens,
  readAhead,
  SHOWN_WAIT,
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

const SIZE = { columns: 112, rows: 104 };

/** A live Session's screen of one row, `text`, stamped by its text. */
const screen = (text: string): PaneScreen => ({
  session: "live",
  stamp: `stamp ${text}`,
  columns: 80,
  rowCount: 24,
  sourceColumns: 80,
  sourceRows: 24,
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
  colors: {
    reversed: false,
    foreground: 0xffffff,
    background: 0,
    cursor: 0xffffff,
    cursorText: 0,
    palette: [],
    foregroundOverridden: false,
    backgroundOverridden: false,
    cursorOverridden: false,
    paletteOverridden: [],
  },
});

/** The Panes each read asked for, in order, with the stamps sent. */
const asked = (panePreviews: jest.Mock<MachineClient["panePreviews"]>) =>
  panePreviews.mock.calls.map(([, asks]) =>
    asks.map(({ pane, known }) => (known === null ? pane : `${pane} (${known})`)),
  );

type Answer = (reads: Record<string, PaneRead>) => void;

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
        usePanePreviews({ panePreviews }, "again", ["a", "b"], reading, SIZE),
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
      ({ panes }: { panes: string[] }) =>
        usePanePreviews({ panePreviews }, "blank", panes, true, SIZE),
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
    const none = noScreen("not-started");
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: none })
      .mockResolvedValueOnce({ a: screen("  ") })
      .mockResolvedValue({ a: screen("$ ") });
    const { result, rerender } = await renderHook(
      ({ told }: { told: string }) =>
        usePanePreviews({ panePreviews }, "unstarted", ["a"], true, SIZE, ["a"], told),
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
    const ended = noScreen("ended");
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValueOnce({ a: ended }).mockResolvedValue({ a: screen("") });
    const { result, rerender } = await renderHook(
      ({ told }: { told: string }) =>
        usePanePreviews({ panePreviews }, "quiet", ["a"], true, SIZE, ["a"], told),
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
    await renderHook(() => usePanePreviews({ panePreviews }, "stood", ["a"], true, SIZE));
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
    let answer: Answer = () => {};
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ c: screen("c1") });
    const { result, rerender } = await renderHook(
      ({ panes }: { panes: string[] }) =>
        usePanePreviews({ panePreviews }, "one-read", panes, true, SIZE),
      { initialProps: { panes: ["a"] } },
    );

    await rerender({ panes: ["c"] });
    expect(panePreviews).toHaveBeenCalledTimes(1);

    await act(async () => answer({ a: screen("a1") }));
    expect(asked(panePreviews).at(-1)).toEqual(["c"]);
    expect(result.current).toEqual({ c: screen("c1") });
  });

  it("sends the stamp of each screen it shows, and keeps the screen unchanged or unavailable", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1"), b: screen("b1") })
      .mockResolvedValueOnce({ a: "unchanged", b: "unavailable" })
      .mockResolvedValue({ a: screen("a2"), b: "unchanged" });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "stamps", ["a", "b"], true, SIZE),
    );
    await act(async () => {});
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1") });
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(result.current).toEqual({ a: screen("a2"), b: screen("b1") });
    expect(asked(panePreviews)).toEqual([
      ["a", "b"],
      ["a (stamp a1)", "b (stamp b1)"],
      // The Pane that was unavailable goes first.
      ["b (stamp b1)", "a (stamp a1)"],
    ]);
    // Every read asks for the same size.
    expect(panePreviews.mock.calls.map(([, , size]) => size)).toEqual([SIZE, SIZE, SIZE]);
  });

  it("asks for the shown Panes first, and again for a listed one that was unavailable", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1"), b: "unavailable", c: screen("c1") })
      .mockResolvedValue({ a: "unchanged", b: screen("b1") });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "first", ["a"], true, SIZE, ["b", "a", "c"]),
    );
    await act(async () => {});
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(asked(panePreviews)).toEqual([
      ["a", "b", "c"],
      ["a (stamp a1)", "b"],
    ]);
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1"), c: screen("c1") });
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(asked(panePreviews).at(-1)).toEqual(["a (stamp a1)"]);
  });

  it("asks first for the Panes whose cards are on screen, the unavailable ones first among them", async () => {
    // More Panes than one request takes, with the cards of two past the first request's on screen.
    const panes = Array.from({ length: 40 }, (_, index) => `p${index}`);
    let onScreen: ReadonlySet<string> = new Set(["p34", "p35"]);
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ p2: "unavailable", p35: "unavailable" })
      .mockResolvedValue({});
    const { rerender } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "busy", panes, true, SIZE, panes, "", () => ({
        panes: onScreen,
        current: true,
        window: { width: 402, height: 874 },
      })),
    );
    await act(async () => {});
    expect(asked(panePreviews)[0]?.slice(0, 3)).toEqual(["p34", "p35", "p0"]);

    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(asked(panePreviews)[1]?.slice(0, 4)).toEqual(["p35", "p34", "p2", "p0"]);

    // A scroll brings other cards on screen: the reads go on at their pace, the next asking first
    // for those.
    onScreen = new Set(["p38"]);
    await rerender({});
    await act(async () => {});
    expect(panePreviews).toHaveBeenCalledTimes(2);
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(asked(panePreviews)[2]?.slice(0, 4)).toEqual(["p38", "p2", "p35", "p0"]);
    expect(asked(panePreviews)[2]).toHaveLength(40);
  });

  it("goes by what the canvas last said once a wait for it at the window's size runs out", async () => {
    // The canvas measured itself before the window said it changed size, so what it said is right
    // but told at the window's size before.
    const panes = Array.from({ length: 40 }, (_, index) => `p${index}`);
    const told: ReadonlySet<string> = new Set(["p38"]);
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValue({});
    await renderHook(() =>
      usePanePreviews({ panePreviews }, "remeasured", panes, true, SIZE, panes, "", () => ({
        panes: told,
        current: false,
        window: { width: 402, height: 874 },
      })),
    );
    await act(async () => {
      jest.advanceTimersByTime(SHOWN_WAIT - 100);
    });
    expect(panePreviews).not.toHaveBeenCalled();

    await act(async () => {
      jest.advanceTimersByTime(200);
    });
    expect(asked(panePreviews)[0]?.slice(0, 2)).toEqual(["p38", "p0"]);

    // The next read, due soon as no Pane has its screen yet, waits no more for that report.
    await act(async () => {
      jest.advanceTimersByTime(FRESH_EVERY + 10);
    });
    expect(panePreviews).toHaveBeenCalledTimes(2);
    expect(asked(panePreviews)[1]?.slice(0, 2)).toEqual(["p38", "p0"]);
  });

  it("reads again at once at a new size", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValue({ a: screen("a1") });
    const { rerender } = await renderHook(
      ({ size }: { size: typeof SIZE }) =>
        usePanePreviews({ panePreviews }, "resized", ["a"], true, size),
      { initialProps: { size: SIZE } },
    );
    await act(async () => {});
    // The same size, laid out again, reads nothing.
    await rerender({ size: { ...SIZE } });
    await act(async () => {});
    expect(panePreviews).toHaveBeenCalledTimes(1);

    await rerender({ size: { columns: 64, rows: 120 } });
    await act(async () => {});
    expect(panePreviews).toHaveBeenCalledTimes(2);
    expect(panePreviews).toHaveBeenLastCalledWith("resized", [{ pane: "a", known: "stamp a1" }], {
      columns: 64,
      rows: 120,
    });
  });

  it("reads one Machine's shown Tab once at a time, whichever Workspace asks", async () => {
    let answer: Answer = () => {};
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockResolvedValue({ b: screen("b1") });
    await renderHook(() => usePanePreviews({ panePreviews }, "shared", ["a"], true, SIZE));
    const other = await renderHook(() =>
      usePanePreviews({ panePreviews }, "shared", ["b"], true, SIZE),
    );
    await act(async () => {});
    expect(panePreviews).toHaveBeenCalledTimes(1);

    await act(async () => answer({ a: screen("a1") }));
    expect(asked(panePreviews)).toEqual([["a"], ["b"]]);
    expect(other.result.current).toEqual({ b: screen("b1") });
  });

  it("reads a listed Pane for its first screen again after a read that answered for none", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    // Refused, as for want of room on the Machine's connection: nothing answers.
    panePreviews.mockResolvedValueOnce({}).mockResolvedValueOnce({ a: screen("a1") });
    panePreviews.mockResolvedValue({ a: "unchanged", b: screen("b1") });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "warming", ["a"], true, SIZE, ["a", "b"]),
    );
    await act(async () => {});
    for (let read = 0; read < 3; read += 1) {
      await act(async () => {
        jest.advanceTimersByTime(PREVIEW_EVERY);
      });
    }
    expect(asked(panePreviews)).toEqual([
      ["a", "b"],
      // Still with no answer for it, after the shown Pane.
      ["a", "b"],
      ["a (stamp a1)", "b"],
      // Answered for: no longer read while not shown.
      ["a (stamp a1)"],
    ]);
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1") });
  });

  it("keeps asking for a hidden Pane that was unavailable when the next read is refused", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1"), b: "unavailable" })
      // Refused, as for want of room on the Machine's connection: nothing answers.
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ a: "unchanged", b: screen("b1") })
      .mockResolvedValue({ a: "unchanged" });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "refused", ["a"], true, SIZE, ["a", "b"]),
    );
    await act(async () => {});
    for (let read = 0; read < 3; read += 1) {
      await act(async () => {
        jest.advanceTimersByTime(PREVIEW_EVERY);
      });
    }
    expect(asked(panePreviews)).toEqual([
      ["a", "b"],
      ["a (stamp a1)", "b"],
      // Left out of the refused read, it is asked for again.
      ["a (stamp a1)", "b"],
      // Answered for: no longer read while not shown.
      ["a (stamp a1)"],
    ]);
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1") });
  });

  it("lets go of every screen of a Machine that no longer sends previews, and shows none", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1"), b: screen("b1") })
      .mockResolvedValueOnce("unsupported")
      .mockResolvedValue({ a: screen("a2") });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "older", ["a"], true, SIZE, ["a", "b"]),
    );
    await act(async () => {});
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1") });

    // It came back on an older SpaceTerm.
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(result.current).toEqual({});
    // Nor does another Workspace of it show one from before.
    const other = await renderHook(() =>
      usePanePreviews({ panePreviews }, "older", ["b"], false, SIZE),
    );
    expect(other.result.current).toEqual({});

    // It reads on, and shows what a newer SpaceTerm sends again.
    await act(async () => {
      jest.advanceTimersByTime(PREVIEW_EVERY);
    });
    expect(result.current).toEqual({ a: screen("a2") });
  });

  it("keeps every listed Pane's screen, so a Tab shown again has its screens at once", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ a: screen("a1"), b: screen("b1") })
      .mockImplementation(() => new Promise(() => {}));
    const listed = ["a", "b"];
    const { result, rerender } = await renderHook(
      ({ panes }: { panes: string[] }) =>
        usePanePreviews({ panePreviews }, "listed", panes, true, SIZE, listed),
      { initialProps: { panes: ["a"] } },
    );
    await act(async () => {});
    // The first read also reads the listed Panes with no screen yet.
    expect(asked(panePreviews).at(-1)).toEqual(["a", "b"]);

    await rerender({ panes: ["b"] });
    // Its screen goes with its stamp.
    expect(asked(panePreviews).at(-1)).toEqual(["b (stamp b1)"]);
    expect(result.current).toEqual({ a: screen("a1"), b: screen("b1") });
  });

  it("lets go of the screen of a Pane no longer listed", async () => {
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValueOnce({ a: screen("a1"), b: screen("b1") });
    const { result, rerender } = await renderHook(
      ({ listed }: { listed: string[] }) =>
        usePanePreviews({ panePreviews }, "unlisted", ["a"], true, SIZE, listed),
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
    await act(async () => readAhead({ panePreviews, getSnapshot }, "ahead", ["x"], SIZE));

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "ahead", ["x"], true, SIZE),
    );
    expect(result.current).toEqual({ x: screen("x0") });
  });

  it("reads ahead with the stamps of the screens it keeps, one read at a time for each Machine", async () => {
    let answer: Answer = () => {};
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockResolvedValueOnce({ x: screen("x0") })
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockImplementation(() => new Promise(() => {}));
    const getSnapshot = () => listing("one-ahead", ["x", "y"]);
    await act(async () => readAhead({ panePreviews, getSnapshot }, "one-ahead", ["x"], SIZE));

    const under = readAhead({ panePreviews, getSnapshot }, "one-ahead", ["x", "y"], SIZE);
    // Another read ahead while that one is under way reads nothing.
    await act(async () => readAhead({ panePreviews, getSnapshot }, "one-ahead", ["y"], SIZE));
    expect(asked(panePreviews)).toEqual([["x"], ["x (stamp x0)", "y"]]);
    expect(panePreviews.mock.calls[1][2]).toBe(SIZE);

    await act(async () => {
      answer({ x: "unchanged", y: screen("y0") });
      await under;
    });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "one-ahead", ["x"], true, SIZE, ["x", "y"]),
    );
    expect(result.current).toEqual({ x: screen("x0"), y: screen("y0") });
  });

  it("keeps what a Pane said through a read ahead of its starting shell, by one clock", async () => {
    const none = noScreen("not-started");
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews.mockResolvedValueOnce({ x: none }).mockResolvedValue({ x: screen("") });
    const getSnapshot = () => listing("starting", ["x"]);
    await act(async () => readAhead({ panePreviews, getSnapshot }, "starting", ["x"], SIZE));
    // Its shell starts, and the sheet reads the Workspace ahead again: live, with no text yet.
    await act(async () => readAhead({ panePreviews, getSnapshot }, "starting", ["x"], SIZE));
    await act(async () => {
      jest.advanceTimersByTime(FRESH_FOR - FRESH_EVERY * 2);
    });

    // The Workspace shows: its Pane still says what it said, and its own read keeps that.
    const { result, rerender } = await renderHook(
      ({ told }: { told: string }) =>
        usePanePreviews({ panePreviews }, "starting", ["x"], true, SIZE, ["x"], told),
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
    const ended = noScreen("ended");
    const getSnapshot = () => listing("late-ahead", ["x"]);
    const first = jest.fn<MachineClient["panePreviews"]>().mockResolvedValue({ x: ended });
    await act(async () =>
      readAhead({ panePreviews: first, getSnapshot }, "late-ahead", ["x"], SIZE),
    );
    // The sheet reads the Workspace ahead again, before the Session starts again: it answers late.
    let answerLate: Answer = () => {};
    const slow = jest.fn<MachineClient["panePreviews"]>(
      () => new Promise((resolve) => (answerLate = resolve)),
    );
    const late = readAhead({ panePreviews: slow, getSnapshot }, "late-ahead", ["x"], SIZE);

    // The Workspace shows, and its own reads find the Session live and empty.
    const panePreviews = jest.fn<MachineClient["panePreviews"]>().mockResolvedValue({
      x: screen(""),
    });
    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "late-ahead", ["x"], true, SIZE),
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
    await act(async () => readAhead({ panePreviews, getSnapshot }, "closed", ["x"], SIZE));
    pruneScreens(next);

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "closed", ["x"], true, SIZE),
    );
    expect(result.current).toEqual({});
  });

  it("keeps no screen read ahead that arrives after its Pane closed", async () => {
    let answer: Answer = () => {};
    const panePreviews = jest.fn<MachineClient["panePreviews"]>();
    panePreviews
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
      .mockImplementation(() => new Promise(() => {}));
    let snapshot = listing("late", ["x"]);
    const read = readAhead({ panePreviews, getSnapshot: () => snapshot }, "late", ["x"], SIZE);
    snapshot = listing("late", ["y"]);
    pruneScreens(snapshot);
    await act(async () => {
      answer({ x: screen("x0") });
      await read;
    });

    const { result } = await renderHook(() =>
      usePanePreviews({ panePreviews }, "late", ["x"], true, SIZE),
    );
    expect(result.current).toEqual({});
  });
});
