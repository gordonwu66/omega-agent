import { clamp01, mix } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const SKY_DIM = 0x0e2238;
const SKY = 0x6fa8d8;
const FAR = 0x1b3a5c;
const NEAR = 0x63e8ff;
const PEAK = 0xc8f9ff;

export type TerrainOptions = {
  speed?: number;
};

function waveHeight(x: number, z: number, t: number): number {
  return (
    Math.sin(x * 1.15 + t * 1.1) * 0.34 +
    Math.cos(z * 0.75 - t * 0.85) * 0.28 +
    Math.sin((x + z) * 0.62 + t * 1.6) * 0.18
  );
}

/**
 * A perspective wireframe landscape: rows of sine-sum terrain projected onto
 * a vanishing point, plus a twinkling star field above the horizon.
 */
export function createTerrainScene({
  speed = 1,
}: TerrainOptions = {}): AsciiScene {
  let cols = 0;
  let rows = 0;
  let stars = new Float32Array(0);

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;

      const n = Math.min(90, Math.max(20, Math.floor(cols * 0.9)));
      stars = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        stars[i * 3] = Math.random() * cols;
        stars[i * 3 + 1] = Math.random() * rows * 0.26;
        stars[i * 3 + 2] = Math.random() * Math.PI * 2;
      }
    },

    render({ grid, t, cellW, cellH }) {
      const tt = t * speed;

      for (let i = 0; i < stars.length; i += 3) {
        const twinkle = 0.5 + 0.5 * Math.sin(tt * 1.4 + stars[i + 2]!);
        const b = 0.12 + 0.4 * twinkle;
        grid.set(
          Math.round(stars[i]!),
          Math.round(stars[i + 1]!),
          twinkle > 0.82 ? 42 /* * */ : 46 /* . */,
          mix(SKY_DIM, SKY, b),
        );
      }

      const horizon = rows * 0.26;
      const focal = cols * 0.2;
      const vscale = cellW / cellH;
      const camY = 1.4;
      const zNear = 0.9;
      const zFar = 7.5;
      const nx = Math.min(84, Math.max(20, cols));
      const nz = 34;
      const cx = cols * 0.5;

      // Faint horizon.
      for (let x = 0; x < cols; x += 2) {
        grid.set(x, Math.round(horizon), 46, 0x17324f);
      }

      for (let j = 0; j < nz; j++) {
        const z = zNear + (j / (nz - 1)) * (zFar - zNear);
        const depth = 1 - (z - zNear) / (zFar - zNear);
        const base = mix(FAR, NEAR, Math.pow(depth, 0.85));

        let prevX = 0;
        let prevY = 0;

        for (let i = 0; i < nx; i++) {
          const x = (i / (nx - 1) - 0.5) * 4.4;
          const h = waveHeight(x, z, tt);
          const sx = cx + (x / z) * focal;
          const sy = horizon + ((camY - h) / z) * focal * vscale;

          if (i > 0) {
            const dx = sx - prevX;
            const dy = sy - prevY;
            const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));

            const heightMix = clamp01(0.3 + h * 0.45 + depth * 0.4);
            const color =
              heightMix > 0.75
                ? mix(base, PEAK, (heightMix - 0.75) / 0.25)
                : base;
            const code = depth > 0.55 ? 126 : depth > 0.25 ? 45 : 46;

            for (let s = 1; s <= steps; s++) {
              const k = s / steps;
              grid.set(
                Math.round(prevX + dx * k),
                Math.round(prevY + dy * k),
                code,
                color,
              );
            }
          }

          prevX = sx;
          prevY = sy;
        }
      }
    },
  };
}
