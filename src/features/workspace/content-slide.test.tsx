import { expect, it } from "@jest/globals";
import { renderHook } from "@testing-library/react-native";

import { useHeldWhile } from "./content-slide";

it("keeps a tile's size from the start of a zoom until it ends, then takes the latest", async () => {
  const { result, rerender } = await renderHook(
    ({ zoom, zooming }: { zoom: number; zooming: boolean }) => useHeldWhile(zoom, zooming),
    { initialProps: { zoom: 1.08, zooming: false } },
  );
  expect(result.current).toBe(1.08);

  // The zoom starts as a preview of another size arrives: the tile keeps the size it had.
  await rerender({ zoom: 1.6, zooming: true });
  expect(result.current).toBe(1.08);
  await rerender({ zoom: 1.4, zooming: true });
  expect(result.current).toBe(1.08);

  await rerender({ zoom: 1.4, zooming: false });
  expect(result.current).toBe(1.4);
});

it("takes a tile's first size from its first screen while a zoom holds it", async () => {
  const { result, rerender } = await renderHook(
    ({ zoom, ready }: { zoom: number; ready: boolean }) => useHeldWhile(zoom, true, ready),
    { initialProps: { zoom: 1.73, ready: false } },
  );
  await rerender({ zoom: 1.08, ready: true });
  expect(result.current).toBe(1.08);
  await rerender({ zoom: 1.4, ready: true });
  expect(result.current).toBe(1.08);
});
