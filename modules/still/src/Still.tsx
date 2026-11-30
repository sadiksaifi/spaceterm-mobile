import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { ViewProps } from "react-native";

export type StillSourceRef = {
  /**
   * Takes a picture of the view's content as it shows now, and shows it in the `StillPicture`
   * inside it, over the content, before the promise settles. A new picture replaces the last.
   */
  take: () => Promise<void>;
  /** Takes the picture away. */
  clear: () => Promise<void>;
};

/** A view that can take a still picture of its content. */
export const StillSource = requireNativeView<ViewProps & { ref?: Ref<StillSourceRef> }>(
  "SpaceTermStill",
  "StillSourceView",
);

/**
 * Where `StillSource` shows its picture, from the view's top-left at the size it was taken. It
 * shows in the first frame, as nothing in it needs drawing.
 */
export const StillPicture = requireNativeView<ViewProps>("SpaceTermStill", "StillPictureView");
