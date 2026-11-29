import { describe, expect, it } from "vitest";

import { NO_SWIPES, settle, slidOff, swipedAside, withLeaving, type Swipes } from "./swipe-close";

const waiting =
  (...keys: string[]) =>
  (key: string) =>
    keys.includes(key);

describe("a card swiped aside", () => {
  it("stays aside while its close waits", () => {
    const swipes = swipedAside(NO_SWIPES, "a");

    const settled = settle(swipes, ["a", "b"], waiting("a"));

    expect(settled).toBe(swipes);
    expect(settled.back).toEqual({});
  });

  it("comes back once its close stops waiting, such as on Cancel or a refusal", () => {
    const swipes = settle(swipedAside(NO_SWIPES, "a"), ["a", "b"], waiting("a"));

    const settled = settle(swipes, ["a", "b"], waiting());

    expect(settled).toEqual({ aside: [], kept: [], sliding: [], back: { a: 1 } });
  });

  it("comes back at once when its close waits on nothing", () => {
    const settled = settle(swipedAside(NO_SWIPES, "a"), ["a"], waiting());

    expect(settled).toEqual({ aside: [], kept: [], sliding: [], back: { a: 1 } });
  });

  it("does not come back once it leaves the list off the screen, and is forgotten", () => {
    const swipes: Swipes = { aside: ["a"], kept: ["a"], sliding: [], back: { a: 2, b: 1 } };

    const settled = settle(swipes, ["b"], waiting());

    expect(settled).toEqual({ aside: [], kept: [], sliding: [], back: { b: 1 } });
  });

  it("comes back again after a second swipe", () => {
    const once = settle(swipedAside(NO_SWIPES, "a"), ["a"], waiting());

    const twice = settle(swipedAside(once, "a"), ["a"], waiting());

    expect(twice.back).toEqual({ a: 2 });
  });

  it("leaves other cards as they are", () => {
    const swipes = swipedAside(swipedAside(NO_SWIPES, "a"), "b");

    const settled = settle(swipes, ["a", "b"], waiting("b"));

    expect(settled).toEqual({ aside: ["b"], kept: [], sliding: ["b"], back: { a: 1 } });
  });
});

describe("a card whose close asked", () => {
  it("keeps its place while aside, though its close stops asking", () => {
    const swipes = settle(swipedAside(NO_SWIPES, "a", true), ["a", "b"], waiting("a"));

    expect(swipes.kept).toEqual(["a"]);
  });

  it("gives up its place record once it comes back, as on Cancel", () => {
    const swipes = settle(swipedAside(NO_SWIPES, "a", true), ["a"], waiting("a"));

    const settled = settle(swipes, ["a"], waiting());

    expect(settled).toEqual({ aside: [], kept: [], sliding: [], back: { a: 1 } });
  });

  it("is forgotten once it leaves the list", () => {
    const swipes = settle(slidOff(swipedAside(NO_SWIPES, "a", true), "a"), ["a"], waiting("a"));

    expect(settle(swipes, [], waiting("a"))).toEqual(NO_SWIPES);
  });
});

describe("a card whose Tab or Pane leaves while it slides", () => {
  it("is remembered, with its count, until it is off the screen", () => {
    const once = settle(swipedAside(NO_SWIPES, "a"), ["a", "b"], waiting());
    const swiped = settle(swipedAside(once, "a"), ["a", "b"], waiting("a"));

    // The Machine answers before the card is off.
    const left = settle(swiped, ["b"], waiting());
    expect(left).toEqual({ aside: [], kept: [], sliding: ["a"], back: { a: 1 } });

    expect(settle(slidOff(left, "a"), ["b"], waiting())).toEqual(NO_SWIPES);
  });

  it("is not remembered once it comes back", () => {
    const settled = settle(swipedAside(NO_SWIPES, "a"), ["a"], waiting());

    expect(settled.sliding).toEqual([]);
  });

  it("is shown at the place it had, so the others close up only once it is off", () => {
    expect(withLeaving(["b", "d"], [{ card: "a", index: 0 }])).toEqual(["a", "b", "d"]);
    expect(
      withLeaving(
        ["b"],
        [
          { card: "c", index: 2 },
          { card: "a", index: 0 },
        ],
      ),
    ).toEqual(["a", "b", "c"]);
  });
});
