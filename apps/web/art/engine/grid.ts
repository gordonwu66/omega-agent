/**
 * A character grid backed by typed arrays.
 *
 * Scenes write a codepoint + packed color per cell; `flush` turns the grid
 * into canvas fillText calls once per frame. Colors are only re-assigned when
 * the packed value changes, which keeps the hot loop cheap for palettes with
 * a handful of colors.
 */

const charCache = new Map<number, string>();
const colorCache = new Map<number, string>();

export function charOf(code: number): string {
  let ch = charCache.get(code);
  if (ch === undefined) {
    ch = String.fromCharCode(code);
    charCache.set(code, ch);
  }
  return ch;
}

export function cssColor(packed: number): string {
  let c = colorCache.get(packed);
  if (c === undefined) {
    c = `#${packed.toString(16).padStart(6, "0")}`;
    colorCache.set(packed, c);
  }
  return c;
}

export class AsciiGrid {
  readonly cols: number;
  readonly rows: number;
  readonly chars: Uint16Array;
  readonly colors: Uint32Array;

  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
    this.chars = new Uint16Array(cols * rows);
    this.colors = new Uint32Array(cols * rows);
  }

  /** Clears glyphs. Colors are left in place; a zero codepoint is skipped. */
  clear(): void {
    this.chars.fill(0);
  }

  set(x: number, y: number, code: number, color: number): void {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const i = y * this.cols + x;
    this.chars[i] = code;
    this.colors[i] = color;
  }

  flush(
    ctx: CanvasRenderingContext2D,
    cellW: number,
    cellH: number,
    font: string,
    defaultColor: number,
    ox = 0,
    oy = 0,
  ): void {
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const { chars, colors, cols, rows } = this;
    let lastColor = -1;

    for (let y = 0; y < rows; y++) {
      const py = oy + (y + 0.5) * cellH;
      const base = y * cols;
      for (let x = 0; x < cols; x++) {
        const i = base + x;
        const code = chars[i]!;
        if (code === 0) continue;

        let color = colors[i]!;
        if (color === 0) color = defaultColor;
        if (color !== lastColor) {
          ctx.fillStyle = cssColor(color);
          lastColor = color;
        }
        ctx.fillText(charOf(code), ox + (x + 0.5) * cellW, py);
      }
    }
  }
}
