import { smoothstep } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";
import { shade } from "./monochrome";

type Bead = {
  u: number;
  x: number;
  y: number;
  z: number;
  col: number;
  row: number;
  depth: number;
};

/** Sweep a round, fluted strand along a spatial figure eight. */
export function createInfinityScene(): AsciiScene {
  const strand: Bead[] = [];
  let depth = new Float32Array(0);
  let nearest = new Int32Array(0);
  let scale = 1;
  const radius = 0.145;

  return {
    setup({ grid, cellW, cellH }) {
      depth = new Float32Array(grid.chars.length);
      nearest = new Int32Array(grid.chars.length);
      scale = Math.min(grid.cols * cellW * 0.46, grid.rows * cellH * 0.76);
      const steps = Math.ceil((scale * 22) / cellW);
      strand.length = 0;
      for (let i = 0; i < steps; i++) {
        const u = (2 * Math.PI * i) / steps;
        strand.push({
          u,
          x: 0.8 * Math.cos(u),
          y: 0.31 * Math.sin(2 * u),
          z: 0.32 * Math.sin(u),
          col: 0,
          row: 0,
          depth: 0,
        });
      }
    },

    render({ grid, cellW, cellH, t }) {
      const { cols, rows } = grid;
      grid.clear();
      depth.fill(-Infinity);
      const angle = (Math.PI * t) / 10;
      const yaw = 0.34 * Math.sin(angle);
      const roll = -0.09 + 0.135 * Math.cos(angle);
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cr = Math.cos(roll);
      const sr = Math.sin(roll);
      const rx = (radius * scale) / cellW;
      const ry = (radius * scale) / cellH;

      // Project overlapping spheres. At the crossing, the front strand
      // hides the back strand regardless of the path's drawing order.
      for (let i = 0; i < strand.length; i++) {
        const bead = strand[i]!;
        const { x, y, z } = bead;
        const a = x * cy + z * sy;
        bead.col = (cols - 1) / 2 + ((a * cr - y * sr) * scale) / cellW;
        bead.row = (rows - 1) / 2 + ((a * sr + y * cr) * scale) / cellH;
        bead.depth = z * cy - x * sy;
        const left = Math.max(0, Math.ceil(bead.col - rx));
        const right = Math.min(cols - 1, bead.col + rx);
        const top = Math.max(0, Math.ceil(bead.row - ry));
        const bottom = Math.min(rows - 1, bead.row + ry);

        for (let row = top; row <= bottom; row++) {
          const ny = (row - bead.row) / ry;
          for (let col = left; col <= right; col++) {
            const nx = (col - bead.col) / rx;
            const d = 1 - nx * nx - ny * ny;
            if (d < 0) continue;
            const surface = bead.depth + radius * Math.sqrt(d);
            const index = row * cols + col;
            if (surface <= depth[index]!) continue;
            depth[index] = surface;
            nearest[index] = i;
          }
        }
      }

      // Shade only the visible surface. The highlights travel along the
      // continuous strand while its orientation changes more slowly.
      for (let i = 0; i < depth.length; i++) {
        if (depth[i] === -Infinity) continue;
        const bead = strand[nearest[i]!]!;
        const nx = ((i % cols) - bead.col) / rx;
        const ny = (Math.floor(i / cols) - bead.row) / ry;
        const nz = (depth[i]! - bead.depth) / radius;
        const diffuse = Math.max(0, -0.44 * nx - 0.69 * ny + 0.57 * nz);
        const groove = 12 * bead.u - 5 * angle + 4 * nz;
        const sheen =
          0.82 + 0.16 * Math.cos(groove) + 0.07 * Math.cos(2 * groove);
        const shadow = 0.56 + 0.44 * smoothstep(-0.3, 0.1, bead.depth);
        shade(grid, i, (0.15 + diffuse * sheen + 0.5 * (1 - nz) ** 3) * shadow);
      }
    },
  };
}
