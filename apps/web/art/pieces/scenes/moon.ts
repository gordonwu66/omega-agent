import { fbm3 } from "../../engine/noise";
import { clamp01, mix, monoPalette } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const RAMP = ".,:;i1tfLCG08@";
const CODES = Array.from(RAMP, (c) => c.charCodeAt(0));

const MAP_W = 256;
const MAP_H = 128;

type Crater = {
  x: number;
  y: number;
  z: number;
  r: number;
  depth: number;
  rim: number;
  cosOuter: number;
};

export type MoonOptions = {
  tint?: string;
};

/**
 * A slow lunar portrait: equirectangular albedo map baked once (fbm + craters
 * + maria), then sampled through the inverse of the moon's spin. Lambert
 * shading puts the terminator on the left, with a faint limb highlight.
 */
export function createMoonScene({
  tint = "#dfe9f5",
}: MoonOptions = {}): AsciiScene {
  const p = monoPalette(tint);

  let map = new Float32Array(0);
  let cols = 0;
  let rows = 0;
  let stars = new Float32Array(0);
  let cx = 0;
  let cy = 0;
  let rx = 1;
  let ry = 1;

  function buildMap() {
    map = new Float32Array(MAP_W * MAP_H);

    const craters: Crater[] = [];
    const count = 40;
    for (let i = 0; i < count; i++) {
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(1 - u * u);
      const radius = 0.03 + Math.pow(Math.random(), 1.6) * 0.22;
      craters.push({
        x: rr * Math.cos(th),
        y: u,
        z: rr * Math.sin(th),
        r: radius,
        depth: 0.1 + Math.random() * 0.22,
        rim: 0.08 + Math.random() * 0.18,
        cosOuter: Math.cos(radius * 1.6),
      });
    }

    for (let v = 0; v < MAP_H; v++) {
      const lat = (0.5 - (v + 0.5) / MAP_H) * Math.PI;
      const cl = Math.cos(lat);
      const sl = Math.sin(lat);

      for (let u = 0; u < MAP_W; u++) {
        const lon = ((u + 0.5) / MAP_W) * Math.PI * 2;
        const nx = cl * Math.sin(lon);
        const ny = sl;
        const nz = cl * Math.cos(lon);

        let albedo =
          0.56 +
          0.3 *
            (fbm3(nx * 3.1 + 11, ny * 3.1 + 7, nz * 3.1 + 3, 4) - 0.5) *
            2;

        const sea = fbm3(nx * 1.35 - 4, ny * 1.35 + 2, nz * 1.35 + 9, 3);
        albedo *= 0.8 + 0.2 * clamp01((sea - 0.42) / 0.22);

        for (const c of craters) {
          const dot = nx * c.x + ny * c.y + nz * c.z;
          if (dot <= c.cosOuter) continue;

          const ang = Math.acos(Math.min(1, dot));
          const d = ang / c.r;
          if (d < 1) albedo -= c.depth * (1 - d * d);
          const rim = Math.exp(-Math.pow((d - 1) / 0.22, 2));
          albedo += c.rim * rim;
        }

        map[v * MAP_W + u] = Math.max(0.1, Math.min(1.08, albedo));
      }
    }
  }

  function sample(nx: number, ny: number, nz: number): number {
    const lon = Math.atan2(nx, nz);
    const lat = Math.asin(Math.max(-1, Math.min(1, ny)));

    let u = (lon / (Math.PI * 2) + 0.5) * MAP_W - 0.5;
    let v = (0.5 - lat / Math.PI) * MAP_H - 0.5;
    u = ((u % MAP_W) + MAP_W) % MAP_W;
    v = Math.max(0, Math.min(MAP_H - 1.001, v));

    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const x1 = (x0 + 1) % MAP_W;
    const y1 = Math.min(MAP_H - 1, y0 + 1);
    const fx = u - x0;
    const fy = v - y0;

    const a = map[y0 * MAP_W + x0]!;
    const b = map[y0 * MAP_W + x1]!;
    const c = map[y1 * MAP_W + x0]!;
    const d = map[y1 * MAP_W + x1]!;
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  }

  return {
    setup({ grid, cellW, cellH }) {
      cols = grid.cols;
      rows = grid.rows;
      cx = cols * 0.5;
      cy = rows * 0.5;

      const aspect = cellH / cellW;
      ry = Math.min(rows * 0.44, (cols * 0.44) / aspect);
      rx = ry * aspect;

      const starCount = Math.min(140, Math.floor(cols * 0.8));
      stars = new Float32Array(starCount * 4);
      for (let i = 0; i < starCount; i++) {
        stars[i * 4] = Math.random() * cols;
        stars[i * 4 + 1] = Math.random() * rows;
        stars[i * 4 + 2] = Math.random() * Math.PI * 2;
        stars[i * 4 + 3] = 0.25 + Math.random() * 0.75;
      }

      buildMap();
    },

    render({ grid, t, cellW, cellH }) {
      const aspect = cellH / cellW;

      for (let i = 0; i < stars.length; i += 4) {
        const tw = 0.45 + 0.55 * Math.sin(t * 1.1 + stars[i + 2]!);
        const mag = stars[i + 3]! * (0.35 + 0.65 * tw);
        grid.set(
          Math.round(stars[i]!),
          Math.round(stars[i + 1]!),
          mag > 0.72 ? 43 : 46,
          mix(p.dark, p.mid, mag),
        );
      }

      const spin = t * 0.07;
      const tilt = -0.12 + Math.sin(t * 0.19) * 0.06;
      const cs = Math.cos(spin);
      const ss = Math.sin(spin);
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);

      // Light from upper-left, toward the viewer.
      const lx = -0.35;
      const ly = -0.4;
      const lz = 0.85;

      for (let y = 0; y < rows; y++) {
        const dy = (y + 0.5 - cy) / ry;
        if (dy < -1 || dy > 1) continue;

        for (let x = 0; x < cols; x++) {
          const dx = (x + 0.5 - cx) / rx;
          const d2 = dx * dx + dy * dy;
          if (d2 > 1) continue;

          const nz = Math.sqrt(1 - d2);
          const nx = dx;
          const ny = dy;

          // Inverse of view = Rx(tilt) * Ry(spin) * object.
          const y1 = ny * ct + nz * st;
          const z1 = -ny * st + nz * ct;
          const x0 = nx * cs - z1 * ss;
          const z0 = nx * ss + z1 * cs;

          const albedo = sample(x0, y1, z0);
          const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
          const limb = 0.72 + 0.28 * nz;
          const rim = Math.pow(1 - nz, 3) * diff * 0.2;
          const lum = clamp01(albedo * (0.035 + 0.97 * diff) * limb + rim);

          if (lum < 0.018) continue;

          const ci = Math.min(
            CODES.length - 1,
            Math.round(Math.pow(lum, 0.85) * (CODES.length - 1)),
          );
          const color =
            lum > 0.86
              ? mix(p.bright, p.hot, (lum - 0.86) / 0.14)
              : mix(p.dark, p.bright, Math.pow(lum, 0.7));

          grid.set(x, y, CODES[ci]!, color);
        }
      }
    },
  };
}
