import { clamp01, mix } from "../../engine/palette";
import type { AsciiGrid } from "../../engine/grid";
import type { AsciiScene } from "../../engine/types";

// Same contrast and character weights as the welcome screen's Saturn.
const RAMP = ".:;-=+xoO08#%@";

export function shade(grid: AsciiGrid, index: number, light: number) {
  if (light < 0.04) return;
  const value = clamp01(light);
  grid.chars[index] = RAMP.charCodeAt(Math.round(value * (RAMP.length - 1)));
  grid.colors[index] = mix(0x383838, 0xaaaaaa, Math.sqrt(value));
}

/** Cache the projection of a tilted disk. Coordinates span [-1, 1] across
 * its long axis, with the same physical scale on both axes. */
export function diskScene<T>(
  tilt: number,
  project: (x: number, y: number) => T | null,
  sample: (cell: T, angle: number) => number,
): AsciiScene {
  const cells: { index: number; data: T }[] = [];
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);

  return {
    setup({ grid, cellW, cellH }) {
      cells.length = 0;
      const { cols, rows } = grid;
      const radius = Math.min(cols * cellW * 0.46, rows * cellH * 0.8);
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const u = ((col + 0.5 - cols / 2) * cellW) / radius;
          const v = ((row + 0.5 - rows / 2) * cellH) / radius;
          const data = project(u * c + v * s, v * c - u * s);
          if (data !== null) cells.push({ index: row * cols + col, data });
        }
      }
    },

    render({ grid, t }) {
      grid.clear();
      const angle = (Math.PI * t) / 10;
      for (const { index, data } of cells) {
        shade(grid, index, sample(data, angle));
      }
    },
  };
}
