import { describe, expect, it, vi } from "vitest";

import { createExpandedGroups, type GroupStorage } from "./expanded-groups-store";

function storage(stored: string | null = null): GroupStorage & { written: string[] } {
  const written: string[] = [];
  return {
    written,
    getItemSync: () => stored,
    setItem: async (_key, value) => void written.push(value),
  };
}

/** Lets the writes queued so far reach the storage. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the expanded Groups", () => {
  it("start collapsed, and expand and collapse for its subscribers", () => {
    const groups = createExpandedGroups(storage());
    const heard = vi.fn();
    groups.subscribe(heard);
    expect(groups.get().size).toBe(0);

    groups.set("g1", true);
    expect(groups.get().has("g1")).toBe(true);
    groups.set("g1", false);
    expect(groups.get().has("g1")).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("stay the same set, untold, when a Group is set as it already is", () => {
    const groups = createExpandedGroups(storage('["g1"]'));
    const heard = vi.fn();
    groups.subscribe(heard);
    const before = groups.get();

    groups.set("g1", true);
    groups.set("g2", false);

    expect(groups.get()).toBe(before);
    expect(heard).not.toHaveBeenCalled();
  });

  it("read the set stored before, and store each change in order", async () => {
    const kept = storage('["g1", 3, "g2"]');
    const groups = createExpandedGroups(kept);
    expect([...groups.get()]).toEqual(["g1", "g2"]);

    groups.set("g3", true);
    groups.set("g1", false);
    await flush();

    expect(kept.written).toEqual(['["g1","g2","g3"]', '["g2","g3"]']);
  });

  it("start empty from a stored set that is not one", () => {
    expect(createExpandedGroups(storage("{")).get().size).toBe(0);
    expect(createExpandedGroups(storage('{"g1": true}')).get().size).toBe(0);
  });

  it("never write over a set that could not be read, though changes still show", async () => {
    const setItem = vi.fn(async () => {});
    const groups = createExpandedGroups({
      getItemSync: () => {
        throw new Error("locked");
      },
      setItem,
    });

    groups.set("g1", true);
    await flush();

    expect(groups.get().has("g1")).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("keep a change on screen and store the next when a write fails", async () => {
    const setItem = vi
      .fn<GroupStorage["setItem"]>()
      .mockRejectedValueOnce(new Error("full"))
      .mockResolvedValue();
    const groups = createExpandedGroups({ getItemSync: () => null, setItem });

    groups.set("g1", true);
    groups.set("g2", true);
    await flush();

    expect(groups.get().has("g1")).toBe(true);
    expect(setItem).toHaveBeenLastCalledWith("expanded-groups", '["g1","g2"]');
  });
});
