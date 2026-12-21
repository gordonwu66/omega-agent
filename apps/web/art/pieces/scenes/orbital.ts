import { clamp01, mix } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const FAR = 0x173a5e;
const NEAR = 0x62e6ff;
const RING_DIM = 0x3d2f73;
const RING = 0x9b7dff;
const SAT = 0xf2f7ff;

type Ring = {
  tilt: number;
  radius: number;
  phase: number;
  rate: number;
};

const RINGS: Ring[] = [
  { tilt: 0.85, radius: 1.42, phase: 0, rate: 0.9 },
  { tilt: -0.55, radius: 1.62, phase: 2.1, rate: -0.65 },
  { tilt: 1.75, radius: 1.28, phase: 4.2, rate: 0.55 },
];

function ringPoint(ring: Ring, angle: number, out: [number, number, number]) {
  const ct = Math.cos(ring.tilt);
  const st = Math.sin(ring.tilt);
  const x = Math.cos(angle) * ring.radius;
  const z = Math.sin(angle) * ring.radius;
  out[0] = x;
  out[1] = -z * st;
  out[2] = z * ct;
}

export type OrbitalOptions = {
  speed?: number;
};

/**
 * A wireframe globe (parallels + meridians) with three tilted orbits and
 * travelling electrons. Points are precomputed in object space and rotated
 * per frame; a z-buffer keeps near points on top.
 */
export function createOrbitalScene({
  speed = 1,
}: OrbitalOptions = {}): AsciiScene {
  let zbuf = new Float32Array(0);
  let cols = 0;
  let rows = 0;

  const px: number[] = [];
  const py: number[] = [];
  const pz: number[] = [];
  const kind: number[] = [];

  // Parallels.
  for (let li = -6; li <= 6; li++) {
    const phi = (li / 6) * (Math.PI * 0.46);
    const y = Math.sin(phi);
    const r = Math.cos(phi);
    const n = 64;
    for (let k = 0; k < n; k++) {
      const th = (k / n) * Math.PI * 2;
      px.push(Math.cos(th) * r);
      py.push(y);
      pz.push(Math.sin(th) * r);
      kind.push(0);
    }
  }

  // Meridians.
  for (let mi = 0; mi < 8; mi++) {
    const th = (mi / 8) * Math.PI * 2;
    const ct = Math.cos(th);
    const st = Math.sin(th);
    const n = 36;
    for (let k = 0; k <= n; k++) {
      const phi = -Math.PI / 2 + (k / n) * Math.PI;
      const r = Math.cos(phi);
      px.push(ct * r);
      py.push(Math.sin(phi));
      pz.push(st * r);
      kind.push(0);
    }
  }

  // Orbits, sampled in their tilted planes.
  for (const ring of RINGS) {
    const n = 128;
    const p: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < n; k++) {
      ringPoint(ring, (k / n) * Math.PI * 2, p);
      px.push(p[0]);
      py.push(p[1]);
      pz.push(p[2]);
      kind.push(1);
    }
  }

  const total = px.length;
  const electron: [number, number, number] = [0, 0, 0];

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;
      zbuf = new Float32Array(cols * rows);
    },

    render({ grid, t, cellW, cellH }) {
      zbuf.fill(0);

      const ry = t * 0.32 * speed;
      const rx = -0.36 + Math.sin(t * 0.23 * speed) * 0.12;
      const cy = Math.cos(ry);
      const sy = Math.sin(ry);
      const cxr = Math.cos(rx);
      const sxr = Math.sin(rx);

      const unitW = (cols * cellW) / cellH;
      const K2 = 4.2;
      const K1 = Math.min(unitW, rows) * 1.32;
      const ox = cols * 0.5;
      const oy = rows * 0.5;
      const aspect = cellH / cellW;

      for (let i = 0; i < total; i++) {
        const x0 = px[i]!;
        const y0 = py[i]!;
        const z0 = pz[i]!;

        const x1 = x0 * cy + z0 * sy;
        const z1 = -x0 * sy + z0 * cy;
        const y1 = y0 * cxr - z1 * sxr;
        const z2 = y0 * sxr + z1 * cxr;

        const ooz = 1 / (K2 + z2);
        const sx = Math.round(ox + x1 * ooz * K1 * aspect);
        const syr = Math.round(oy + y1 * ooz * K1);
        if (sx < 0 || syr < 0 || sx >= cols || syr >= rows) continue;

        const zi = syr * cols + sx;
        if (ooz <= zbuf[zi]!) continue;
        zbuf[zi] = ooz;

        const d = clamp01((1 - z2) / 2);
        const isRing = kind[i] === 1;
        const color = isRing
          ? mix(RING_DIM, RING, Math.pow(d, 0.7))
          : mix(FAR, NEAR, Math.pow(d, 0.8));
        const code = isRing
          ? d > 0.6
            ? 45 // -
            : 46 // .
          : d > 0.78
            ? 42 // *
            : d > 0.5
              ? 43 // +
              : d > 0.24
                ? 58 // :
                : 46; // .

        grid.set(sx, syr, code, color);
      }

      // Electrons: a short trail behind each ring's head.
      for (const ring of RINGS) {
        const head = t * ring.rate * speed + ring.phase;
        for (let s = 0; s < 5; s++) {
          const a = head - s * 0.055;
          ringPoint(ring, a, electron);
          const [x0, y0, z0] = electron;

          const x1 = x0 * cy + z0 * sy;
          const z1 = -x0 * sy + z0 * cy;
          const y1 = y0 * cxr - z1 * sxr;
          const z2 = y0 * sxr + z1 * cxr;

          const ooz = 1 / (K2 + z2);
          const sx = Math.round(ox + x1 * ooz * K1 * aspect);
          const syr = Math.round(oy + y1 * ooz * K1);
          if (sx < 0 || syr < 0 || sx >= cols || syr >= rows) continue;

          const zi = syr * cols + sx;
          if (ooz < zbuf[zi]!) continue;
          zbuf[zi] = ooz;

          const fade = 1 - s / 5;
          const color = mix(RING, SAT, fade);
          grid.set(sx, syr, s === 0 ? 64 /* @ */ : 42 /* * */, color);
        }
      }
    },
  };
}
