/**
 * The space a tile's name takes under its snapshot at the text size the person chose, in points
 * or dp: `nameBand` of the line the name's text style takes. It follows the text size as the
 * person changes it. Implemented per platform in `pane-name.ios.ts` and `pane-name.android.ts`.
 */
export function usePaneNameBand(): number;
