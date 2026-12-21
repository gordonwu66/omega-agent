import { fbm3 } from "../../engine/noise";
import { clamp01, mix, smoothstep } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const BODY = ".:;-=+xoO08#%@";
const RINGS = ".:-=+*#%@";
const OUTER = 2.32;
const ROLL = (-26 * Math.PI) / 180;
const OPENING = (17 * Math.PI) / 180;
const cos = Math.cos(ROLL);
const sin = Math.sin(ROLL);
const rise = Math.sin(OPENING);
const depth = Math.cos(OPENING);

// Projected half-extents of the outer ellipse, in planet radii.
const halfWidth = OUTER * Math.hypot(cos, sin * rise);
const halfHeight = OUTER * Math.hypot(sin, cos * rise);

function ringLight(r: number) {
  if (r < 1.24 || r > OUTER) return 0;
  if (r < 1.52) return 0.22 + 0.09 * Math.cos(44 * r);
  if (r < 1.9) return 0.87 + 0.1 * Math.sin(28 * r);
  if (r < 2.09) return 0;
  return r < 2.24 ? 0.56 : 0.96;
}

type SurfaceCell = {
  index: number;
  x: number;
  y: number;
  z: number;
  light: number;
  rim: number;
};

type RingCell = {
  index: number;
  longitude: number;
  radius: number;
  light: number;
};

/** Cache the projected geometry and shadows, then rotate both textures. */
export function createSaturnMonoScene(): AsciiScene {
  const surface: SurfaceCell[] = [];
  const rings: RingCell[] = [];

  return {
    setup({ grid, cellW, cellH }) {
      const { cols, rows } = grid;
      surface.length = 0;
      rings.length = 0;
      const radius = Math.min(
        (cols * cellW * 0.45) / halfWidth,
        (rows * cellH * 0.41) / halfHeight,
      );
      const dx = cellW / radius;
      const dy = cellH / radius;

      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const index = row * cols + col;
          const u = (col + 0.5 - cols / 2) * dx;
          const v = (row + 0.5 - rows / 2) * dy;
          const x = u * cos + v * sin;
          const y = v * cos - u * sin;
          const distance = Math.hypot(u, v);
          const onPlanet = distance <= 1;

          // Sample the area of a glyph so even the slim outer ring stays
          // continuous. Positive y is the half passing in front of Saturn.
          let ring = 0;
          if ((!onPlanet || y > 0) && Math.abs(y) <= OUTER * rise + dy) {
            for (let i = -1; i <= 1; i++) {
              for (let j = -1; j <= 1; j++) {
                const a = x + (i * dx * cos + j * dy * sin) / 3;
                const b = (y + (j * dy * cos - i * dx * sin) / 3) / rise;
                ring += ringLight(Math.hypot(a, b)) / 9;
              }
            }
          }
          if (ring > 0.08) {
            // Fade the far arcs into shadow as they pass behind the limb.
            const far = 0.68 * smoothstep(1, 1.35, distance);
            const light = ring * (far + (1 - far) * smoothstep(-0.18, 0.18, y));
            // Undo the foreshortening to measure angles in the ring plane.
            const ringZ = y / rise;
            rings.push({
              index,
              longitude: Math.atan2(x, ringZ),
              radius: Math.hypot(x, ringZ),
              light,
            });
          } else if (onPlanet) {
            const z = Math.sqrt(1 - distance * distance);
            const diffuse = Math.max(0, -0.63 * u - 0.52 * v + 0.58 * z);
            const shadow = y > 0 ? ringLight(Math.hypot(x, (y - 0.1) / rise)) : 0;
            surface.push({
              index,
              x,
              y: z * rise - y * depth,
              z: y * rise + z * depth,
              light: (0.13 + 0.94 * diffuse) * (1 - shadow),
              rim: 0.38 * (1 - z) ** 3,
            });
          }
        }
      }
    },

    render({ grid, t }) {
      grid.clear();
      const angle = (t * Math.PI) / 10;
      for (const cell of rings) {
        // The outer band orbits more slowly. Three repeats around the ring
        // keep both bands seamless over the planet's 20-second cycle.
        const phase = 3 * cell.longitude - (cell.radius < 2 ? 3 : 2) * angle;
        const density =
          0.94 +
          0.24 * Math.cos(2 * phase) +
          0.16 * Math.sin(5 * phase + 4 * cell.radius) +
          0.1 * Math.cos(11 * phase - 8 * cell.radius);
        const light = clamp01(cell.light * density);
        grid.chars[cell.index] = RINGS.charCodeAt(
          Math.round(light * (RINGS.length - 1)),
        );
        grid.colors[cell.index] = mix(0x404040, 0x9c9c9c, Math.sqrt(light));
      }

      const c = Math.cos(angle);
      const s = Math.sin(angle);
      for (const cell of surface) {
        // Rotate the cloud coordinates about the polar axis. Sampling in
        // 3D keeps the texture continuous through the poles and the seam.
        const x = cell.x * c - cell.z * s;
        const z = cell.z * c + cell.x * s;
        const y = cell.y;
        const cloud = fbm3(4 * x, 12 * y, 4 * z, 3) - 0.5;
        const band = 17 * y + 1.5 * cloud;
        const albedo =
          0.76 +
          0.17 * Math.cos(band) +
          0.08 * Math.sin(2.8 * band) +
          0.45 * cloud;
        const light = clamp01(albedo * cell.light + cell.rim);
        grid.chars[cell.index] = BODY.charCodeAt(
          Math.round(light * (BODY.length - 1)),
        );
        grid.colors[cell.index] = mix(0x383838, 0xaaaaaa, Math.sqrt(light));
      }
    },
  };
}
