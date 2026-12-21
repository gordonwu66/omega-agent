import { fbm2, fbm3 } from "../../engine/noise";
import { clamp01, mix, monoPalette } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const RAMP = ".,:;i1tfLCG08@";
const CODES = Array.from(RAMP, (c) => c.charCodeAt(0));

type Crater = { x: number; y: number; rx: number; ry: number };
type Shoot = { x: number; y: number; vx: number; vy: number; born: number };

export type HorizonOptions = {
  tint?: string;
};

/**
 * A lunar horizon: banded planet half-set behind a curved, cratered ridge,
 * with a sparse star field and the occasional shooting star.
 */
export function createHorizonScene({
  tint = "#dfe9f5",
}: HorizonOptions = {}): AsciiScene {
  const p = monoPalette(tint);

  let cols = 0;
  let rows = 0;
  let stars = new Float32Array(0);
  let craters: Crater[] = [];
  let nextShoot = 7;
  let shoot: Shoot | null = null;

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;

      const count = Math.min(140, Math.floor(cols * 0.8));
      stars = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) {
        stars[i * 4] = Math.random() * cols;
        stars[i * 4 + 1] = Math.random() * rows * 0.58;
        stars[i * 4 + 2] = Math.random() * Math.PI * 2;
        stars[i * 4 + 3] = 0.2 + Math.random() * 0.8;
      }

      craters = [
        { x: cols * 0.2, y: rows * 0.84, rx: cols * 0.13, ry: rows * 0.1 },
        { x: cols * 0.52, y: rows * 0.93, rx: cols * 0.09, ry: rows * 0.07 },
        { x: cols * 0.83, y: rows * 0.8, rx: cols * 0.08, ry: rows * 0.06 },
      ];

      nextShoot = 6;
      shoot = null;
    },

    render({ grid, t, cellW, cellH }) {
      const aspect = cellH / cellW;

      for (let i = 0; i < stars.length; i += 4) {
        const tw = 0.45 + 0.55 * Math.sin(t * 1.15 + stars[i + 2]!);
        const mag = stars[i + 3]! * (0.3 + 0.7 * tw);
        grid.set(
          Math.round(stars[i]!),
          Math.round(stars[i + 1]!),
          mag > 0.7 ? 43 : 46,
          mix(p.dark, p.mid, mag),
        );
      }

      if (!shoot && t > nextShoot) {
        shoot = {
          x: cols * (0.12 + Math.random() * 0.55),
          y: rows * (0.05 + Math.random() * 0.25),
          vx: 16 + Math.random() * 10,
          vy: 5 + Math.random() * 4,
          born: t,
        };
        nextShoot = t + 9 + Math.random() * 8;
      }
      if (shoot) {
        const age = t - shoot.born;
        if (age > 1.1) {
          shoot = null;
        } else {
          for (let s = 0; s < 9; s++) {
            const at = age - s * 0.028;
            if (at < 0) continue;
            const fade = 1 - s / 9;
            grid.set(
              Math.round(shoot.x + shoot.vx * at),
              Math.round(shoot.y + shoot.vy * at),
              s < 2 ? 42 : 46,
              mix(p.dark, p.bright, fade * 0.85),
            );
          }
        }
      }

      const horizon = rows * 0.64;
      const R = Math.min(rows * 0.36, (cols * 0.32) / aspect);
      const prx = R * aspect;
      const px = cols * 0.68;
      const py = horizon - R * 0.18 + Math.sin(t * 0.05) * rows * 0.015;

      const lx = -0.55;
      const ly = -0.45;
      const lz = 0.7;

      for (let y = Math.max(0, Math.floor(py - R)); y <= Math.min(rows - 1, Math.ceil(py + R)); y++) {
        const dy = (y + 0.5 - py) / R;
        for (let x = Math.max(0, Math.floor(px - prx)); x <= Math.min(cols - 1, Math.ceil(px + prx)); x++) {
          const dx = (x + 0.5 - px) / prx;
          const d2 = dx * dx + dy * dy;
          if (d2 > 1) continue;

          const nz = Math.sqrt(1 - d2);
          const nx = dx;
          const ny = dy;

          const albedo =
            0.56 +
            0.22 *
              (fbm3(nx * 2.3 + 3, ny * 2.3 - 1, nz * 2.3 + 5, 4) - 0.5) *
              2;
          const band =
            0.5 +
            0.5 *
              Math.sin(
                ny * 11 +
                  fbm3(nx * 1.5, ny * 2.5, nz * 1.5, 2) * 2.2,
              );
          const a = albedo * (0.76 + 0.24 * band);

          const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
          const limb = 0.7 + 0.3 * nz;
          const rim = Math.pow(1 - nz, 3) * diff * 0.4;
          const lum = clamp01(a * (0.03 + 0.97 * diff) * limb + rim);
          if (lum < 0.02) continue;

          const ci = Math.min(
            CODES.length - 1,
            Math.round(Math.pow(lum, 0.85) * (CODES.length - 1)),
          );
          grid.set(
            x,
            y,
            CODES[ci]!,
            lum > 0.86
              ? mix(p.bright, p.hot, (lum - 0.86) / 0.14)
              : mix(p.dark, p.bright, Math.pow(lum, 0.7)),
          );
        }
      }

      // Ground silhouette, with a curved horizon and a lit ridge line.
      const ground = new Float32Array(cols);
      for (let x = 0; x < cols; x++) {
        const nx = (x + 0.5 - cols * 0.5) / cols;
        ground[x] =
          horizon +
          nx * nx * rows * 0.18 +
          (fbm2(x * 0.09, 3.7, 3) - 0.5) * rows * 0.06;
      }

      for (let x = 0; x < cols; x++) {
        const top = Math.max(0, Math.floor(ground[x]!));
        for (let y = top; y < rows; y++) {
          if (y === top) {
            const ridge = fbm2(x * 0.14, 9.1, 2);
            grid.set(
              x,
              y,
              ridge > 0.5 ? 126 : 95,
              mix(p.mid, p.bright, 0.55),
            );
            continue;
          }
          const n = fbm2(x * 0.22, y * 0.32, 3);
          if (n > 0.78) {
            grid.set(x, y, 58, mix(p.dark, p.dim, 0.6));
          } else if (n > 0.56) {
            grid.set(x, y, 46, mix(p.dark, p.dim, 0.4));
          } else {
            grid.set(x, y, 44, p.dark);
          }
        }
      }

      for (const c of craters) {
        const x0 = Math.max(0, Math.floor(c.x - c.rx * 1.1));
        const x1 = Math.min(cols - 1, Math.ceil(c.x + c.rx * 1.1));
        const y0 = Math.max(0, Math.floor(c.y - c.ry * 1.1));
        const y1 = Math.min(rows - 1, Math.ceil(c.y + c.ry * 1.1));

        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            if (y <= ground[x]!) continue;
            const ex = (x + 0.5 - c.x) / c.rx;
            const ey = (y + 0.5 - c.y) / c.ry;
            const d = ex * ex + ey * ey;
            if (Math.abs(d - 1) < 0.2) {
              grid.set(
                x,
                y,
                ey < 0 ? 126 : 45,
                ey < 0
                  ? mix(p.mid, p.bright, 0.7)
                  : mix(p.dim, p.mid, 0.6),
              );
            }
          }
        }
      }
    },
  };
}
