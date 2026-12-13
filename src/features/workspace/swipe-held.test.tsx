import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";

import { SWIPE_REST, useSwipeHeld } from "./swipe-held";

// The edge swipe's word that its pictures are at rest, as the test sends it.
const mockSettled = new Set<() => void>();
jest.mock("@/modules/edge-swipe", () => ({
  addSwipeSettledListener: (listener: () => void) => {
    mockSettled.add(listener);
    return { remove: () => mockSettled.delete(listener) };
  },
}));
const settle = () => act(async () => mockSettled.forEach((tell) => tell()));

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  mockSettled.clear();
});

async function renderHeld() {
  const hook = await renderHook(({ swiping }: { swiping: boolean }) => useSwipeHeld(swiping), {
    initialProps: { swiping: false },
  });
  return {
    held: () => hook.result.current,
    swiping: (swiping: boolean) => act(async () => hook.rerender({ swiping })),
  };
}

it("holds from the swipe's start until its picture springs back, after the Workspace lets go", async () => {
  const { held, swiping } = await renderHeld();
  expect(held()).toBe(false);

  await swiping(true);
  expect(held()).toBe(true);
  // Let go short: the Workspace hears of it as the picture starts back.
  await swiping(false);
  expect(held()).toBe(true);

  await settle();
  expect(held()).toBe(false);
});

it("holds through a landing that ends after the stack says the screen is gone", async () => {
  const { held, swiping } = await renderHeld();
  await swiping(true);
  await swiping(false);
  await act(async () => jest.advanceTimersByTime(SWIPE_REST - 1));
  expect(held()).toBe(true);

  await settle();
  expect(held()).toBe(false);
});

it("lets go as the picture lands, though the Workspace still says the screen is leaving", async () => {
  const { held, swiping } = await renderHeld();
  await swiping(true);

  await settle();
  expect(held()).toBe(false);
  // The stack says the screen is gone after.
  await swiping(false);
  expect(held()).toBe(false);
});

it("lets go a while after the swipe ends should the edge swipe never say", async () => {
  const { held, swiping } = await renderHeld();
  await swiping(true);
  await swiping(false);

  await act(async () => jest.advanceTimersByTime(SWIPE_REST));
  expect(held()).toBe(false);
});
