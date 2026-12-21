import { fbm3 } from "../../engine/noise";
import {
  clamp01,
  mix,
  monoPalette,
  smoothstep,
} from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const RAMP = ".,:;i1tfLCG08@";
const CODES = Array.from(RAMP, (c) => c.charCodeAt(0));

const RING_RAMP = " .:-=+*#";
const RING_CODES = Array.from(RING_RAMP, (c) => c.charCodeAt(0));

const MAP_W = 384;
const MAP_H = 192;
const TAU = Math.PI * 2;

type Spot = { x: number; y: number; z: number; r: number; dark: number };

function seededRandom(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSpot(lon: number, lat: number, r: number, dark: number): Spot {
  const cl = Math.cos(lat);
  return { x: cl * Math.sin(lon), y: Math.sin(lat), z: cl * Math.cos(lon), r, dark };
}

function ringDensity(rt: number): number {
  let d = 0.14;
  d +=
    0.34 *
    smoothstep(0.02, 0.12, rt) *
    (1 - smoothstep(0.28, 0.35, rt));
  d +=
    0.55 *
    smoothstep(0.3, 0.38, rt) *
    (1 - smoothstep(0.54, 0.6, rt));
  d +=
    0.34 *
    smoothstep(0.64, 0.7, rt) *
    (1 - smoothstep(0.9, 0.95, rt));
  d *= 1 - 0.88 * Math.exp(-Math.pow((rt - 0.61) / 0.035, 2));
  d *= 1 - 0.65 * Math.exp(-Math.pow((rt - 0.84) / 0.02, 2));
  d *= smoothstep(0, 0.03, rt) * (1 - smoothstep(0.94, 1, rt));
  return clamp01(d);
}

export type SaturnOptions = {
  tint?: string;
  /** Axial tilt in radians. 0.42 is ~24°, 0.28 is ~16°. */
  tilt?: number;
  /** In-plane roll in radians. -0.38 is ~-22°. */
  roll?: number;
  /** Angular velocity in radians per second. */
  speed?: number;
  /** Debug/tuning: draw the ring system. */
  rings?: boolean;
  /** Debug/tuning: draw the planet sphere. */
  planet?: boolean;
};

/**
 * A ringed planet. Bands and storm spots are baked into an equirectangular
 * map once, sampled through the inverse of a slow spin. The rings are sampled
 * as a dense set of points in the equatorial plane, depth-sorted against the
 * sphere, with a Cassini gap and the planet's shadow across the far side.
 */
export function createSaturnScene({
  tint = "#dfe9f5",
  tilt = 0.42,
  roll = -0.38,
  speed = 0.18,
  rings = true,
  planet = true,
}: SaturnOptions = {}): AsciiScene {
  const p = monoPalette(tint);

  let map = new Float32Array(0);
  let cols = 0;
  let rows = 0;
  let R = 1;
  let cx = 0;
  let cy = 0;
  let zbuf = new Float32Array(0);

  function buildMap() {
    map = new Float32Array(MAP_W * MAP_H);

    const random = seededRandom(0x53415455);
    const spots: Spot[] = [makeSpot(0.65, -0.18, 0.16, 0.3)];
    for (let i = 0; i < 7; i++) {
      const u = random() * 1.5 - 0.75;
      const th = random() * TAU;
      const rr = Math.sqrt(1 - u * u);
      spots.push({
        x: rr * Math.cos(th),
        y: u,
        z: rr * Math.sin(th),
        r: 0.05 + random() * 0.1,
        dark: random() < 0.6 ? 0.2 : -0.14,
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

        const warp =
          (fbm3(nx * 1.7 + 3, ny * 1.7 + 8, nz * 1.7 + 1, 3) - 0.5) * 1.7;
        const band = 0.5 + 0.5 * Math.sin(ny * 13 + warp);
        let a = 0.4 + 0.42 * band;
        a += 0.05 * Math.sin(ny * 37 + warp * 2);

        for (const s of spots) {
          const dot = nx * s.x + ny * s.y + nz * s.z;
          if (dot <= Math.cos(s.r)) continue;
          const ang = Math.acos(Math.min(1, dot));
          const d = ang / s.r;
          a -= s.dark * Math.exp(-d * d * 2.2);
        }

        a *= 0.82 + 0.18 * Math.cos(lat);
        map[v * MAP_W + u] = Math.max(0.1, Math.min(1.05, a));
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
      cy = rows * 0.48;

      const aspect = cellH / cellW;
      const ringY =
        Math.abs(Math.sin(roll)) +
        Math.sin(tilt) * Math.abs(Math.cos(roll));
      const ringFit = (rows * 0.62) / (2.32 * Math.max(0.2, ringY));
      R = Math.min(
        rows * 0.33,
        (cols * 0.43) / (2.3 * aspect),
        ringFit,
      );

      zbuf = new Float32Array(cols * rows);
      buildMap();
    },

    render({ grid, t, cellW, cellH }) {
      zbuf.fill(-99);
      const aspect = cellH / cellW;

      const spin = t * speed;
      const tiltX = tilt;
      const tiltZ = roll;

      const cs = Math.cos(spin);
      const ss = Math.sin(spin);
      const cxr = Math.cos(tiltX);
      const sxr = Math.sin(tiltX);
      const cz = Math.cos(tiltZ);
      const sz = Math.sin(tiltZ);

      const lx = -0.45;
      const ly = -0.4;
      const lz = 0.8;

      // Rings first; the sphere will depth-test against them.
      const inner = 1.28;
      const outer = 2.32;
      const radialSteps = Math.max(40, Math.ceil(R * 3.5));
      const angularSteps = Math.max(
        420,
        Math.ceil(TAU * outer * R * aspect * 1.25),
      );

      for (let ri = 0; rings && ri <= radialSteps; ri++) {
        const r = inner + (outer - inner) * (ri / radialSteps);
        const rt = (r - inner) / (outer - inner);

        const density = ringDensity(rt);
        if (density < 0.03) continue;

        for (let ai = 0; ai < angularSteps; ai++) {
          const th = (ai / angularSteps) * Math.PI * 2;
          const ox = r * Math.cos(th);
          const oz = r * Math.sin(th);

          // Keep the ring geometry fixed in view space; only its fine texture
          // advects. This suggests orbiting particles without moving the grid
          // samples and introducing sub-cell shimmer.
          const x1 = ox;
          const z1 = oz;
          const y2 = -z1 * sxr;
          const z2 = z1 * cxr;
          const vx = x1 * cz - y2 * sz;
          const vy = x1 * sz + y2 * cz;
          const vz = z2;

          const px = Math.round(cx + vx * R * aspect);
          const py = Math.round(cy + vy * R);
          if (px < 0 || py < 0 || px >= cols || py >= rows) continue;

          const zi = py * cols + px;
          if (vz <= zbuf[zi]!) continue;

          // Planet's shadow across the far side of the rings.
          const along = vx * lx + vy * ly + vz * lz;
          let shade = 1;
          if (along < 0) {
            const sx = vx - along * lx;
            const sy = vy - along * ly;
            const sz2 = vz - along * lz;
            if (Math.hypot(sx, sy, sz2) < 1) shade = 0.32;
          }

          const flow = th - spin * 0.7;
          const tex =
            0.94 + 0.04 * Math.sin(flow * 13 + r * 4) +
            0.02 * Math.sin(flow * 27 - r * 9);
          const b = clamp01(density * tex * shade);
          if (b < 0.03) continue;

          zbuf[zi] = vz;
          const ci = Math.min(
            RING_CODES.length - 1,
            Math.round(b * (RING_CODES.length - 1)),
          );
          grid.set(
            px,
            py,
            RING_CODES[ci]!,
            mix(p.dim, p.bright, 0.15 + 0.65 * b),
          );
        }
      }

      // Sphere.
      const rx = R * aspect;
      for (let y = 0; planet && y < rows; y++) {
        const dy = (y + 0.5 - cy) / R;
        if (dy < -1 || dy > 1) continue;

        for (let x = 0; x < cols; x++) {
          const dx = (x + 0.5 - cx) / rx;
          const d2 = dx * dx + dy * dy;
          if (d2 > 1) continue;

          const nz = Math.sqrt(1 - d2);
          const nx = dx;
          const ny = dy;

          // Inverse of view = Rz * Rx * Ry * object.
          const x1 = nx * cz + ny * sz;
          const y1 = -nx * sz + ny * cz;
          const y2 = y1 * cxr + nz * sxr;
          const z2 = -y1 * sxr + nz * cxr;
          const x3 = x1 * cs - z2 * ss;
          const z3 = x1 * ss + z2 * cs;

          const zi = y * cols + x;
          if (nz <= zbuf[zi]!) continue;

          const albedo = sample(x3, y2, z3);
          const diff = Math.max(0, nx * lx + ny * ly + nz * lz);
          const limb = 0.75 + 0.25 * nz;
          const rim = Math.pow(1 - nz, 3) * diff * 0.22;
          const lum = clamp01(albedo * (0.055 + 0.945 * diff) * limb + rim);
          if (lum < 0.018) continue;

          zbuf[zi] = nz;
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
    },
  };
}
