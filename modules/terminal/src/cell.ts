import { requireNativeModule } from "expo";

/** A cell of the live terminal, in points or density-independent pixels. */
export type CellSize = { width: number; height: number };

type CellModule = { cellSize(fontSize: number): CellSize };

const measured = new Map<number, CellSize>();

/** A cell of the live terminal at `fontSize`, as its native view measures its font. */
export function cellSize(fontSize: number): CellSize {
  let cell = measured.get(fontSize);
  if (cell === undefined) {
    // Asked for here, so code that only imports this module needs no native module.
    cell = requireNativeModule<CellModule>("SpaceTermTerminal").cellSize(fontSize);
    measured.set(fontSize, cell);
  }
  return cell;
}
