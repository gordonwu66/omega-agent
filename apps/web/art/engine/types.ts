import type { AsciiGrid } from "./grid";

export type AsciiPointer = {
  /** Column in grid coordinates, -1 when inactive. */
  x: number;
  /** Row in grid coordinates, -1 when inactive. */
  y: number;
  active: boolean;
};

export type AsciiFrame = {
  grid: AsciiGrid;
  /** Seconds since mount. */
  t: number;
  /** Seconds since previous frame, clamped. */
  dt: number;
  frame: number;
  /** CSS pixels. */
  width: number;
  height: number;
  /** Size of one character cell in CSS pixels. */
  cellW: number;
  cellH: number;
  pointer: AsciiPointer;
};

export type AsciiSetupFrame = Omit<
  AsciiFrame,
  "t" | "dt" | "frame" | "pointer"
>;

export type AsciiScene = {
  /** Called on mount and whenever the grid is resized. */
  setup?: (frame: AsciiSetupFrame) => void;
  render: (frame: AsciiFrame) => void;
};
