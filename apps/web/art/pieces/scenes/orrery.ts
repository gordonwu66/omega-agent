import { mix, monoPalette } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const RAMP = ".,:;+*#%@";
const CODES = Array.from(RAMP, (c) => c.charCodeAt(0));

type Orbit = {
  rx: number;
  ry: number;
  speed: number;
  phase: number;
  size: number;
  moon: boolean;
};

export type OrreryOptions = {
  tint?: string;
};

/**
 * A tilted orrery: four elliptical orbits around a flaring star, planets on
 * Kepler-ish periods, a moon on the outer world, and a slow rotation of the
 * whole system. A z-buffer lets planets transit the star.
 */
export function createOrreryScene({
  tint = "#dfe9f5",
}: OrreryOptions = {}): AsciiScene {
  const p = monoPalette(tint);

  let cols = 0;
  let rows = 0;
  let orbits: Orbit[] = [];
  let zbuf = new Float32Array(0);
  let stars = new Float32Array(0);

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;

      const radii = [0.15, 0.245, 0.34, 0.44];
      const speeds = [0.5, 0.32, 0.21, 0.14];
      const phases = [0.5, 2.2, 4.1, 5.7];
      const sizes = [0, 1, 1, 2];

      orbits = radii.map((f, i) => ({
        rx: cols * f,
        ry: cols * f * 0.23,
        speed: speeds[i]!,
        phase: phases[i]!,
        size: sizes[i]!,
        moon: i === 3,
      }));

      zbuf = new Float32Array(cols * rows);

      const starCount = Math.min(40, Math.floor(cols * 0.3));
      stars = new Float32Array(starCount * 3);
      for (let i = 0; i < starCount; i++) {
        stars[i * 3] = Math.random() * cols;
        stars[i * 3 + 1] = Math.random() * rows;
        stars[i * 3 + 2] = Math.random() * Math.PI * 2;
      }
    },

    render({ grid, t, cellW, cellH }) {
      zbuf.fill(0);

      const aspect = cellH / cellW;
      const cx = cols * 0.5;
      const cy = rows * 0.5;
      const rot = t * 0.035;
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);

      for (let i = 0; i < stars.length; i += 3) {
        const tw = 0.4 + 0.6 * Math.sin(t * 1.2 + stars[i + 2]!);
        grid.set(
          Math.round(stars[i]!),
          Math.round(stars[i + 1]!),
          46,
          mix(p.dark, p.dim, 0.25 + 0.45 * tw),
        );
      }

      for (const o of orbits) {
        const n = 270;
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2;
          const x = o.rx * Math.cos(a);
          const y = o.ry * Math.sin(a);
          grid.set(
            Math.round(cx + x * cr - y * sr),
            Math.round(cy + x * sr + y * cr),
            46,
            p.dark,
          );
        }
      }

      // Trails first so planets stay on top.
      for (const o of orbits) {
        const a = t * o.speed + o.phase;
        for (let s = 8; s >= 1; s--) {
          const aa = a - s * 0.055;
          const x = o.rx * Math.cos(aa);
          const y = o.ry * Math.sin(aa);
          const fade = 1 - s / 9;
          grid.set(
            Math.round(cx + x * cr - y * sr),
            Math.round(cy + x * sr + y * cr),
            s < 3 ? 42 : 46,
            mix(p.dark, p.mid, 0.55 * fade),
          );
        }
      }

      // Star core + flares, at z = 0.
      const starR = 6;
      const xMin = Math.max(0, Math.floor(cx - starR * aspect));
      const xMax = Math.min(cols - 1, Math.ceil(cx + starR * aspect));
      const yMin = Math.max(0, Math.floor(cy - starR));
      const yMax = Math.min(rows - 1, Math.ceil(cy + starR));

      for (let y = yMin; y <= yMax; y++) {
        const dy = y + 0.5 - cy;
        for (let x = xMin; x <= xMax; x++) {
          const dx = (x + 0.5 - cx) / aspect;
          const d = Math.hypot(dx, dy);
          let i = Math.exp(-(d * d) / 2.4);
          i = Math.max(
            i,
            Math.exp(-Math.abs(dy) * 1.6) *
              Math.exp(-Math.abs(dx) / 4.5) *
              0.6,
          );
          i = Math.max(
            i,
            Math.exp(-Math.abs(dx) * 1.6) *
              Math.exp(-Math.abs(dy) / 4.5) *
              0.6,
          );
          if (i < 0.04) continue;

          const zi = y * cols + x;
          if (0 < zbuf[zi]!) continue;
          zbuf[zi] = 0;

          const ci = Math.min(
            CODES.length - 1,
            Math.round(Math.pow(i, 0.6) * (CODES.length - 1)),
          );
          grid.set(x, y, CODES[ci]!, mix(p.dim, p.hot, Math.pow(i, 0.75)));
        }
      }

      for (const o of orbits) {
        const a = t * o.speed + o.phase;
        const x = o.rx * Math.cos(a);
        const y = o.ry * Math.sin(a);
        const px = Math.round(cx + x * cr - y * sr);
        const py = Math.round(cy + x * sr + y * cr);
        if (px < 0 || py < 0 || px >= cols || py >= rows) continue;

        const z = Math.sin(a);
        const zi = py * cols + px;
        if (z <= zbuf[zi]!) continue;
        zbuf[zi] = z;

        const code = o.size === 0 ? 42 : o.size === 1 ? 79 : 64;
        const color = mix(p.bright, p.hot, 0.25 + 0.4 * ((z + 1) / 2));
        grid.set(px, py, code, color);

        for (const [gx, gy] of [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ] as const) {
          const qx = px + gx;
          const qy = py + gy;
          if (qx < 0 || qy < 0 || qx >= cols || qy >= rows) continue;
          const qi = qy * cols + qx;
          if (z <= zbuf[qi]!) continue;
          zbuf[qi] = z;
          grid.set(qx, qy, 43, mix(p.dim, p.mid, 0.55));
        }

        if (o.moon) {
          const ma = t * 2.1 + o.phase;
          const mxp = px + Math.round(3.4 * Math.cos(ma));
          const myp = py + Math.round(1.2 * Math.sin(ma));
          if (mxp < 0 || myp < 0 || mxp >= cols || myp >= rows) continue;
          const mi = myp * cols + mxp;
          if (z <= zbuf[mi]!) continue;
          zbuf[mi] = z;
          grid.set(mxp, myp, 46, mix(p.mid, p.bright, 0.6));
        }
      }
    },
  };
}
