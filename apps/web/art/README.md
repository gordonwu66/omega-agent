# ASCII Lab

Standalone, dependency-free React art pieces for the Omega web app. View the
gallery at **`/art`** while the web dev server is running.

```
apps/web/art/
  engine/
    ascii-canvas.tsx   React host: canvas, DPR, resize, RAF, visibility, a11y
    grid.ts            typed-array character grid + batched fillText flush
    palette.ts         packed RGB + interpolation helpers
    types.ts           AsciiScene / AsciiFrame contracts
  pieces/
    torus.tsx          <Torus />          spinning 3D donut
    rain.tsx           <Rain />           matrix rain
    orbital.tsx        <Orbital />        wireframe globe + orbits
    terrain.tsx        <Terrain />        perspective wireframe landscape
    pulse.tsx          <Pulse />          expanding wavefronts (pointer-aware)
    moon.tsx           <Moon />           cratered lunar portrait
    saturn.tsx         <Saturn />         ringed planet with shadow
    saturn-mono.tsx    <SaturnMono />     grayscale Saturn with rotating clouds
    black-hole.tsx     <BlackHole />      lensed accretion disk
    galaxy.tsx         <Galaxy />         rotating spiral arms and dust lanes
    infinity.tsx       <InfinityKnot />   rocking 3D figure eight
    eclipse.tsx        <Eclipse />        near-total, compact corona
    orrery.tsx         <Orrery />         tilted orbital system
    horizon.tsx        <Horizon />        planetrise over a cratered ridge
    scenes/            pure scene factories, no React
```

**`/art/space`** compares Black Hole, Galaxy, and Infinity Knot with SaturnMono
at chat size (308 × 179 px, `cell={6}`). All four loop in 20 seconds.
The larger studies below have a live tint switcher.

## Usage

```tsx
import { Pulse, Rain, SaturnMono, Torus } from "@/art";

<SaturnMono cell={10} />
<Torus cell={16} />
<Rain cell={13} speed={1.2} />
<Pulse cell={13} interactive />
```

Every piece accepts `cell` (font size in px), `className`, `style`,
`ariaLabel`, and its own tuning props. The parent controls size; the component
fills it.

## Approach

After looking at how people render large ASCII scenes in the browser, the
trade-off is:

| Approach | Cost |
| --- | --- |
| DOM node per glyph | Layout/reflow per frame; unusable past a few hundred cells |
| Canvas 2D + `fillText` per cell | Fine to ~5–6k cells at 60fps; simplest |
| Canvas 2D + pre-rasterized glyph atlas | Scales further; avoids font work |
| WebGL instanced quads + glyph atlas | Tens of thousands of cells; overkill here |

These pieces target hero/tile sizes (roughly 1–4k visible cells), so the engine
uses **one canvas, one `fillText` per non-empty cell, and a typed-array grid**.
Colors are packed into a `Uint32Array` and `fillStyle` is only reassigned when
the color changes. React renders once; the animation loop never re-renders it.

If a piece grows past ~8k cells, the upgrade path is a glyph atlas rendered
once per cell size and `drawImage` per cell — the scene API does not change.

## Behavior

- `ResizeObserver` resizes the canvas and rebuilds the grid.
- `IntersectionObserver` and `visibilitychange` pause offscreen/hidden loops.
- `prefers-reduced-motion: reduce` renders one still frame and never starts RAF.
- Device pixel ratio is capped at 2.
- Canvases are `aria-hidden` unless an `ariaLabel` is supplied.

## Adding a piece

1. Write a `createXScene(): AsciiScene` in `pieces/scenes/` that calls
   `grid.set(x, y, codepoint, packedColor)` each frame.
2. Wrap it in a tiny `"use client"` component with `useMemo` + `<AsciiCanvas>`.
3. Export both from `art/index.ts`.

Scenes are pure TypeScript and can be previewed in a terminal by calling
`setup` + `render` against an `AsciiGrid` — no browser required.
