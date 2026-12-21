import { clamp01, mix } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const CHARS = ".,-~:;=!*#$@";
const CODES = Array.from(CHARS, (c) => c.charCodeAt(0));

const DIM = 0x123c58;
const MID = 0x2f81f7;
const HOT = 0xa5f3ff;

export type TorusOptions = {
  /** Rotation multiplier. */
  speed?: number;
};

/**
 * The classic spinning donut, rendered with a z-buffer and a Lambert term.
 * Source of the shape: Andy Sloane's donut.c.
 */
export function createTorusScene({ speed = 1 }: TorusOptions = {}): AsciiScene {
  let zbuf = new Float32Array(0);
  let cols = 0;
  let rows = 0;

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;
      zbuf = new Float32Array(cols * rows);
    },

    render({ grid, t, cellW, cellH }) {
      zbuf.fill(0);

      const A = t * 0.75 * speed;
      const B = t * 0.42 * speed;
      const cA = Math.cos(A);
      const sA = Math.sin(A);
      const cB = Math.cos(B);
      const sB = Math.sin(B);

      const R1 = 1;
      const R2 = 2.05;
      const K2 = 6;
      const unitW = (cols * cellW) / cellH;
      const K1 = Math.min(unitW, rows) * 0.78;
      const cx = cols * 0.5;
      const cy = rows * 0.5;
      const aspect = cellH / cellW;

      // Light in view space: upper-left, slightly toward the camera.
      const lx = 0.38;
      const ly = -0.58;
      const lz = -0.72;

      for (let th = 0; th < Math.PI * 2; th += 0.09) {
        const ct = Math.cos(th);
        const st = Math.sin(th);

        for (let ph = 0; ph < Math.PI * 2; ph += 0.04) {
          const cp = Math.cos(ph);
          const sp = Math.sin(ph);

          const nx = cp * ct;
          const ny = cp * st;
          const nz = sp;

          const x = (R2 + R1 * cp) * ct;
          const y = (R2 + R1 * cp) * st;
          const z0 = R1 * sp;

          // Rotate around X, then Y.
          const y1 = y * cA - z0 * sA;
          const z1 = y * sA + z0 * cA;
          const x2 = x * cB + z1 * sB;
          const z2 = -x * sB + z1 * cB;

          // Rotate the normal the same way.
          const ny1 = ny * cA - nz * sA;
          const nz1 = ny * sA + nz * cA;
          const nx2 = nx * cB + nz1 * sB;
          const nz2 = -nx * sB + nz1 * cB;

          const ooz = 1 / (K2 + z2);
          const px = Math.round(cx + x2 * ooz * K1 * aspect);
          const py = Math.round(cy + y1 * ooz * K1);
          if (px < 0 || py < 0 || px >= cols || py >= rows) continue;

          const zi = py * cols + px;
          if (ooz <= zbuf[zi]!) continue;

          const lambert = Math.max(0, nx2 * lx + ny1 * ly + nz2 * lz);
          const depth = clamp01((ooz * K2 - 0.72) / 0.62);
          const lum = clamp01(0.14 + 0.78 * lambert + 0.12 * depth);

          const ci = Math.min(
            CODES.length - 1,
            Math.round(lum * (CODES.length - 1)),
          );
          const color =
            lum > 0.72
              ? mix(MID, HOT, (lum - 0.72) / 0.28)
              : mix(DIM, MID, lum / 0.72);

          zbuf[zi] = ooz;
          grid.set(px, py, CODES[ci]!, color);
        }
      }
    },
  };
}
