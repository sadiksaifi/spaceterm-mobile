import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSavedViews, type ViewStorage } from "./saved-view-store";

function memory(initial: string | null = null) {
  let value = initial;
  const storage = {
    getItemSync: vi.fn(() => value),
    setItem: vi.fn(async (_key: string, next: string) => {
      value = next;
    }),
  } satisfies ViewStorage;
  return { storage, stored: () => (value === null ? null : JSON.parse(value)) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createSavedViews", () => {
  it("reads the disk once, at the start", () => {
    const { storage } = memory(JSON.stringify({ m: { w: { tab: "t1", zoom: { t1: "p1" } } } }));
    const views = createSavedViews(storage);

    expect(views.get("m", "w")).toEqual({ tab: "t1", zoom: { t1: "p1" } });
    views.get("m", "w");
    expect(storage.getItemSync).toHaveBeenCalledTimes(1);
  });

  it("shows a change at once and writes the changes around it to the disk in one write", async () => {
    const { storage, stored } = memory();
    const views = createSavedViews(storage, { delay: 100 });
    const listener = vi.fn();
    views.subscribe(listener);

    views.select("m", "w", "t1");
    views.zoom("m", "w", "t1", "p1");

    expect(views.get("m", "w")).toEqual({ tab: "t1", zoom: { t1: "p1" } });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(storage.setItem).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ m: { w: { tab: "t1", zoom: { t1: "p1" } } } });
  });

  it("keeps the change on screen when the write fails", async () => {
    const { storage } = memory();
    storage.setItem.mockRejectedValueOnce(new Error("disk full"));
    const views = createSavedViews(storage);

    views.select("m", "w", "t1");
    await views.flush();

    expect(views.get("m", "w").tab).toBe("t1");
  });

  it("keeps the same view object, and tells no one, when nothing changes", () => {
    const { storage } = memory();
    const views = createSavedViews(storage);
    views.select("m", "w", "t1");
    const before = views.get("m", "w");
    const listener = vi.fn();
    views.subscribe(listener);

    views.select("m", "w", "t1");
    views.zoom("m", "w", "t1", null);

    expect(views.get("m", "w")).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it("forgets the Workspaces it is not told to keep", async () => {
    const { storage, stored } = memory();
    const views = createSavedViews(storage);
    views.select("m", "w1", "t1");
    views.select("m", "w2", "t2");

    views.prune((_machine, workspace) => workspace === "w2");
    await views.flush();

    expect(views.get("m", "w1")).toEqual({ tab: null, zoom: {} });
    expect(stored()).toEqual({ m: { w2: { tab: "t2", zoom: {} } } });
  });

  it("leaves out what it cannot read, and starts empty from a damaged value", () => {
    const partly = JSON.stringify({ m: { w1: { tab: 4, zoom: { t: 1, u: "p" } }, w2: "x" } });

    expect(createSavedViews(memory(partly).storage).get("m", "w1")).toEqual({
      tab: null,
      zoom: { u: "p" },
    });
    expect(createSavedViews(memory("{").storage).get("m", "w1")).toEqual({ tab: null, zoom: {} });
  });

  it("never writes over views it could not read", async () => {
    const { storage } = memory();
    storage.getItemSync.mockImplementation(() => {
      throw new Error("locked");
    });
    const views = createSavedViews(storage);

    views.select("m", "w", "t1");
    await views.flush();

    expect(views.get("m", "w").tab).toBe("t1");
    expect(storage.setItem).not.toHaveBeenCalled();
  });
});
