import { describe, expect, it } from "@jest/globals";
import { act, renderHook } from "@testing-library/react-native";
import { createRef, type ReactNode } from "react";

import { LiveTerminals } from "./frame-model";
import { useMenuControls } from "./live-terminal-state";

describe("useMenuControls", () => {
  it("offers no Cancel Upload for an upload a Pane's earlier terminal view told of", async () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <LiveTerminals value={() => {}}>{children}</LiveTerminals>
    );
    const terminal = createRef<never>();
    const { result, rerender } = await renderHook(
      ({ pane }: { pane: string }) => useMenuControls(pane, terminal),
      { wrapper, initialProps: { pane: "a" } },
    );
    await act(async () => result.current.onUpload({ nativeEvent: { uploading: true } }));
    expect(result.current.cancelUpload).not.toBeNull();

    // Another Pane's view takes its place, and Pane A's comes back with a view of its own, which
    // tells only of changes: the upload ended meanwhile.
    await rerender({ pane: "b" });
    await rerender({ pane: "a" });
    expect(result.current.cancelUpload).toBeNull();
  });
});
