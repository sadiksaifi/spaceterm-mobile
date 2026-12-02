import { requireNativeView } from "expo";
import type { Ref } from "react";
import type { ViewProps } from "react-native";

export type StillSourceRef = {
  /**
   * Takes a picture of the view's content as it shows now, and shows it in the `StillPicture`
   * numbered `picture` inside it, in the order they are rendered, before the promise settles. Any
   * other `StillPicture` loses its picture in the same frame, and its `StillLayer` goes with it.
   * `moving` says the content is moving now, so the picture is of this very frame, not the one
   * before. Rejects, and changes no picture, when the content could not all be copied or no
   * `StillPicture` has that number.
   */
  take: (picture: number, moving: boolean) => Promise<void>;
  /** Takes every picture away. */
  clear: () => Promise<void>;
};

/** A view that can take a still picture of its content. */
export const StillSource = requireNativeView<ViewProps & { ref?: Ref<StillSourceRef> }>(
  "SpaceTermStill",
  "StillSourceView",
);

/**
 * Where `StillSource` shows a picture, from the view's top-left at the size it was taken. It
 * shows in the first frame, as nothing in it needs drawing.
 */
export const StillPicture = requireNativeView<ViewProps>("SpaceTermStill", "StillPictureView");

/**
 * What the app draws around one `StillPicture`, as a shade under it or a fill behind it. It shows
 * only while that picture has one, so all of it comes and goes with the picture, in one frame.
 */
export const StillLayer = requireNativeView<ViewProps>("SpaceTermStill", "StillLayerView");
