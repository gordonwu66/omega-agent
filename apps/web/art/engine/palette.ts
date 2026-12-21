/** Packed 0xRRGGBB helpers. Cheap enough for per-frame use, no allocation. */

export function pack(r: number, g: number, b: number): number {
  return ((r & 255) << 16) | ((g & 255) << 8) | (b & 255);
}

export function packHex(hex: string): number {
  let h = hex.replace("#", "").trim();
  if (h.length === 3) {
    h = h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]!;
  }
  const n = Number.parseInt(h, 16);
  return Number.isFinite(n) ? n & 0xffffff : 0xffffff;
}

export function mix(a: number, b: number, t: number): number {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  return (
    (Math.round(ar + (br - ar) * k) << 16) |
    (Math.round(ag + (bg - ag) * k) << 8) |
    Math.round(ab + (bb - ab) * k)
  );
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * A single-hue palette: every step is the same tint at a different luminance.
 * Used by the space pieces so a tint prop keeps the whole scene monochrome.
 */
export type MonoPalette = {
  tint: number;
  dark: number;
  dim: number;
  mid: number;
  bright: number;
  hot: number;
};

export function monoPalette(tintHex = "#dfe9f5"): MonoPalette {
  const tint = packHex(tintHex);
  return {
    tint,
    dark: mix(0x000000, tint, 0.14),
    dim: mix(0x000000, tint, 0.36),
    mid: mix(0x000000, tint, 0.64),
    bright: tint,
    hot: mix(tint, 0xffffff, 0.38),
  };
}
