import { clamp01, mix } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

type Wave = { x: number; y: number; born: number };

const DIM = 0x12314a;
const MID = 0x2f81f7;
const HOT = 0x8ef7ff;
const WHITE = 0xffffff;

const SPACING = 2;
const WAVE_LIFE = 4;
const MAX_WAVES = 24;

export type PulseOptions = {
  speed?: number;
};

/**
 * A lattice of cells lit by expanding wavefronts. Auto-pulses from the center;
 * with `interactive` enabled, moving the pointer emits ripples too.
 */
export function createPulseScene({
  speed = 1,
}: PulseOptions = {}): AsciiScene {
  let cols = 0;
  let rows = 0;
  let waves: Wave[] = [];
  let nextAuto = 0;
  let lastPointerX = -999;
  let lastPointerY = -999;
  let lastPointerEmit = -999;

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;
      waves = [];
      nextAuto = 0;
    },

    render({ grid, t, pointer }) {
      const tt = t * speed;

      if (tt >= nextAuto) {
        waves.push({ x: cols * 0.5, y: rows * 0.5, born: tt });
        nextAuto = tt + 1.5;
      }

      if (pointer.active) {
        const moved = Math.hypot(
          pointer.x - lastPointerX,
          pointer.y - lastPointerY,
        );
        if (moved > 4 && tt - lastPointerEmit > 0.1) {
          waves.push({ x: pointer.x, y: pointer.y, born: tt });
          lastPointerEmit = tt;
          lastPointerX = pointer.x;
          lastPointerY = pointer.y;
        }
      }

      waves = waves.filter((w) => tt - w.born < WAVE_LIFE);
      if (waves.length > MAX_WAVES) waves.splice(0, waves.length - MAX_WAVES);

      const cxm = cols * 0.5;
      const cym = rows * 0.5;
      const maxD = Math.hypot(cxm, cym) * 1.4 || 1;

      for (let y = 0; y < rows; y += SPACING) {
        for (let x = 0; x < cols; x += SPACING) {
          const d = Math.hypot(x - cxm, y - cym);
          let v = 0.04 + 0.035 * Math.sin(d * 0.28 - tt * 1.6);

          for (const w of waves) {
            const age = tt - w.born;
            const radius = age * 13;
            const band = Math.hypot(x - w.x, y - w.y) - radius;
            const width = 2.2 + age * 0.8;
            v +=
              Math.exp(-(band * band) / (width * width)) *
              Math.exp(-age * 0.55) *
              (1 - d / maxD);
          }

          v = clamp01(v);
          if (v < 0.06) continue;

          const code =
            v > 0.82 ? 35 : v > 0.62 ? 42 : v > 0.4 ? 43 : v > 0.2 ? 58 : 46;
          const color =
            v > 0.75 ? mix(HOT, WHITE, (v - 0.75) / 0.25) : mix(DIM, MID, v / 0.75);

          grid.set(x, y, code, color);
        }
      }
    },
  };
}
