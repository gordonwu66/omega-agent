import { clamp01, mix, monoPalette } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const RAMP = ".,:;+*#%@";
const CODES = Array.from(RAMP, (c) => c.charCodeAt(0));

export type EclipseOptions = {
  tint?: string;
};

/**
 * A near-total eclipse: the moon almost covers the sun, leaving a thin
 * photosphere crescent, with a compact rayed corona just off the limb.
 * The two discs stay the subject; the glow is cut close to the sun.
 */
export function createEclipseScene({
  tint = "#dfe9f5",
}: EclipseOptions = {}): AsciiScene {
  const p = monoPalette(tint);

  let cols = 0;
  let rows = 0;
  let stars = new Float32Array(0);

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;

      const count = Math.min(160, Math.floor(cols * 0.9));
      stars = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        stars[i * 3] = Math.random() * cols;
        stars[i * 3 + 1] = Math.random() * rows;
        stars[i * 3 + 2] = Math.random() * Math.PI * 2;
      }
    },

    render({ grid, t, cellW, cellH }) {
      const aspect = cellH / cellW;

      for (let i = 0; i < stars.length; i += 3) {
        const tw = 0.45 + 0.55 * Math.sin(t * 1.3 + stars[i + 2]!);
        const b = 0.15 + 0.35 * tw;
        grid.set(
          Math.round(stars[i]!),
          Math.round(stars[i + 1]!),
          tw > 0.8 ? 43 : 46,
          mix(p.dark, p.dim, b),
        );
      }

      const cx = cols * 0.5;
      const cy = rows * 0.5;
      const Rs = Math.min(rows * 0.27, (cols * 0.2) / aspect);
      const sunRx = Rs * aspect;

      const Rm = Rs * 0.97;
      const moonRx = Rm * aspect;
      const mx = cx + sunRx * 0.14 + Math.sin(t * 0.13) * sunRx * 0.03;
      const my = cy - Rs * 0.04 + Math.cos(t * 0.11) * Rs * 0.03;

      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const mdx = (x + 0.5 - mx) / moonRx;
          const mdy = (y + 0.5 - my) / Rm;
          const dm = Math.hypot(mdx, mdy);

          if (dm <= 1) {
            const rim = dm > 0.9;
            grid.set(
              x,
              y,
              rim ? 58 : 46,
              rim ? mix(p.dim, p.mid, 0.55) : p.dark,
            );
            continue;
          }

          const dx = (x + 0.5 - cx) / sunRx;
          const dy = (y + 0.5 - cy) / Rs;
          const d = Math.hypot(dx, dy);

          if (d <= 1) {
            grid.set(x, y, 64, p.hot);
            continue;
          }

          // Compact corona only; no wide outer haze.
          if (d > 1.55) continue;

          const ang = Math.atan2(dy, dx);
          const ray =
            0.5 +
            0.5 *
              Math.sin(ang * 22 + Math.sin(ang * 5 + t * 0.45) * 1.8 + t * 0.2);
          const base = Math.exp(-(d - 1) * 7.5);
          const inner = Math.exp(-(d - 1) * 14) * 0.55;
          const glow = clamp01(base * (0.3 + 0.7 * ray * ray) + inner);
          if (glow < 0.02) continue;

          const ci = Math.min(
            CODES.length - 1,
            Math.round(Math.pow(glow, 0.7) * (CODES.length - 1)),
          );
          grid.set(
            x,
            y,
            CODES[ci]!,
            mix(p.dim, p.hot, Math.pow(glow, 0.8)),
          );
        }
      }

      // Baily's beads on the side facing the photosphere.
      const toSun = Math.atan2(cy - my, cx - mx);
      for (let k = -2; k <= 2; k++) {
        const a = toSun + k * 0.035;
        grid.set(
          Math.round(mx + Math.cos(a) * moonRx),
          Math.round(my + Math.sin(a) * Rm),
          64,
          p.hot,
        );
      }
    },
  };
}
