import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { ViewProps } from "react-native";

export type StillSourceRef = {
  /**
   * Takes a picture of the view's content as it shows now, and returns its number for
   * `StillPicture`. Only the last picture taken can still be shown.
   */
  take: () => Promise<number>;
};

/** A view that can take a still picture of its content. */
export const StillSource = requireNativeView<ViewProps & { ref?: Ref<StillSourceRef> }>(
  "SpaceTermStill",
  "StillSourceView",
);

/**
 * The picture `StillSource` took with this number, from the view's top-left at the size it was
 * taken. It shows in the first frame, as nothing in it needs drawing.
 */
export const StillPicture = requireNativeView<ViewProps & { picture: number }>(
  "SpaceTermStill",
  "StillPictureView",
);
