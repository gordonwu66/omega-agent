import { clamp01, mix } from "../../engine/palette";
import type { AsciiScene } from "../../engine/types";

const GLYPHS =
  "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789:.=*+-<>|";
const CODES = Array.from(GLYPHS, (c) => c.charCodeAt(0));

const DIM = 0x0d3b21;
const MID = 0x2ea55a;
const HOT = 0x6dff9e;
const HEAD = 0xdfffe9;

function randomGlyph(): number {
  return CODES[(Math.random() * CODES.length) | 0]!;
}

export type RainOptions = {
  /** Fall-speed multiplier. */
  speed?: number;
  /** Column-density multiplier (affects speed, not column count). */
  density?: number;
};

/**
 * Matrix rain: per-cell intensity decays exponentially, so each head leaves a
 * fading trail without storing per-column history. Glyphs persist while their
 * cell still has intensity.
 */
export function createRainScene({
  speed = 1,
  density = 1,
}: RainOptions = {}): AsciiScene {
  let cols = 0;
  let rows = 0;
  let intensity = new Float32Array(0);
  let glyphs = new Uint16Array(0);
  let head = new Float32Array(0);
  let vel = new Float32Array(0);
  let lastRow = new Int32Array(0);

  function resetColumn(c: number, initial: boolean) {
    vel[c] = (7 + Math.random() * 15) * speed * density;
    head[c] = initial ? Math.random() * rows : -Math.random() * rows * 0.7;
    lastRow[c] = Math.floor(head[c]!);
  }

  return {
    setup({ grid }) {
      cols = grid.cols;
      rows = grid.rows;
      intensity = new Float32Array(cols * rows);
      glyphs = new Uint16Array(cols * rows);
      head = new Float32Array(cols);
      vel = new Float32Array(cols);
      lastRow = new Int32Array(cols);

      for (let c = 0; c < cols; c++) {
        resetColumn(c, true);
        // Seed a short trail so the first frame is already raining.
        const h = Math.floor(head[c]!);
        for (let y = Math.max(0, h - 10); y <= Math.min(rows - 1, h); y++) {
          const i = y * cols + c;
          intensity[i] = 1 - (h - y) / 12;
          glyphs[i] = randomGlyph();
        }
      }
    },

    render({ grid, dt }) {
      const decay = Math.exp(-dt * 2.9);
      for (let i = 0; i < intensity.length; i++) {
        intensity[i] = intensity[i]! * decay;
      }

      for (let c = 0; c < cols; c++) {
        head[c] = head[c]! + vel[c]! * dt;
        const r = Math.floor(head[c]!);
        if (r !== lastRow[c]) {
          lastRow[c] = r;
          if (r >= 0 && r < rows) {
            const i = r * cols + c;
            intensity[i] = 1;
            glyphs[i] = randomGlyph();
          }
        }
        if (head[c]! > rows + 4) resetColumn(c, false);
      }

      const mutations = Math.max(1, (cols * rows * 0.002) | 0);
      for (let k = 0; k < mutations; k++) {
        const i = (Math.random() * glyphs.length) | 0;
        if (intensity[i]! > 0.12) glyphs[i] = randomGlyph();
      }

      for (let i = 0; i < intensity.length; i++) {
        const v = intensity[i]!;
        if (v < 0.025) continue;

        const b = clamp01(v);
        const color =
          b > 0.78 ? HEAD : mix(DIM, b > 0.55 ? HOT : MID, Math.pow(b, 0.8));
        grid.set(i % cols, (i / cols) | 0, glyphs[i]!, color);
      }
    },
  };
}
