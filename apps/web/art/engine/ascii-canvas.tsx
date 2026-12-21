"use client";

import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { AsciiGrid } from "./grid";
import { packHex } from "./palette";
import type { AsciiPointer, AsciiScene } from "./types";

const DEFAULT_FONT =
  'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

export type ArtProps = {
  /** Font size of one cell in CSS pixels. */
  cell?: number;
  fontFamily?: string;
  /** Fallback color for cells that did not set one. */
  color?: string;
  /** Enables pointer tracking (grid coordinates in `frame.pointer`). */
  interactive?: boolean;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
};

export type AsciiCanvasProps = ArtProps & { scene: AsciiScene };

/**
 * Hosts a scene on a single canvas.
 *
 * The React tree renders once; every frame runs imperatively in a RAF loop and
 * writes to typed arrays, so animation never re-renders React. The loop pauses
 * offscreen and on hidden tabs, and renders a single still frame under
 * `prefers-reduced-motion`.
 */
export function AsciiCanvas({
  scene,
  cell = 14,
  fontFamily = DEFAULT_FONT,
  color = "#e6e8eb",
  interactive = false,
  className,
  style,
  ariaLabel,
}: AsciiCanvasProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const wrapEl = wrapRef.current;
    const canvasEl = canvasRef.current;
    if (!wrapEl || !canvasEl) return;

    const context = canvasEl.getContext("2d");
    if (!context) return;

    const wrap: HTMLDivElement = wrapEl;
    const canvas: HTMLCanvasElement = canvasEl;
    const ctx: CanvasRenderingContext2D = context;

    const font = `${cell}px ${fontFamily}`;
    const defaultColor = packHex(color);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pointer: AsciiPointer = { x: -1, y: -1, active: false };

    let grid: AsciiGrid | null = null;
    let cellW = cell;
    let cellH = cell;
    let cols = 0;
    let rows = 0;
    let width = 0;
    let height = 0;
    let offsetX = 0;
    let offsetY = 0;
    let raf = 0;
    let last = 0;
    let elapsed = 0;
    let frameCount = 0;
    let visible = true;
    let disposed = false;

    function measure() {
      ctx.font = font;
      const m = ctx.measureText("M").width;
      cellW = m > 0 ? m : cell * 0.6;
      cellH = cell;
    }

    function draw(now: number) {
      if (!grid) return;
      const dt = reduced
        ? 0
        : Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      if (!reduced) elapsed += dt;

      ctx.clearRect(0, 0, width, height);
      scene.render({
        grid,
        t: reduced ? 1.6 : elapsed,
        dt,
        frame: frameCount++,
        width,
        height,
        cellW,
        cellH,
        pointer,
      });
      grid.flush(ctx, cellW, cellH, font, defaultColor, offsetX, offsetY);
    }

    function loop(now: number) {
      if (disposed) return;
      draw(now);
      raf = requestAnimationFrame(loop);
    }

    function start() {
      if (raf || reduced || disposed) return;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }

    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    function sync() {
      if (reduced) return;
      if (visible && !document.hidden) start();
      else stop();
    }

    function resize() {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      measure();
      cols = Math.max(1, Math.floor(width / cellW));
      rows = Math.max(1, Math.floor(height / cellH));
      offsetX = (width - cols * cellW) / 2;
      offsetY = (height - rows * cellH) / 2;

      grid = new AsciiGrid(cols, rows);
      scene.setup?.({ grid, width, height, cellW, cellH });

      if (reduced) draw(performance.now());
    }

    let resizeQueued = false;
    const ro = new ResizeObserver(() => {
      if (resizeQueued) return;
      resizeQueued = true;
      requestAnimationFrame(() => {
        resizeQueued = false;
        if (!disposed) resize();
      });
    });
    ro.observe(wrap);

    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        visible = entry.isIntersecting;
        sync();
      },
      { rootMargin: "80px", threshold: 0 },
    );
    io.observe(wrap);

    const onVisibility = () => sync();
    document.addEventListener("visibilitychange", onVisibility);

    function onPointer(e: PointerEvent) {
      const r = wrap.getBoundingClientRect();
      pointer.x = (e.clientX - r.left - offsetX) / cellW;
      pointer.y = (e.clientY - r.top - offsetY) / cellH;
      pointer.active = true;
    }
    function onPointerLeave() {
      pointer.active = false;
    }
    wrap.addEventListener("pointermove", onPointer);
    wrap.addEventListener("pointerdown", onPointer);
    wrap.addEventListener("pointerleave", onPointerLeave);

    resize();
    sync();

    return () => {
      disposed = true;
      stop();
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      wrap.removeEventListener("pointermove", onPointer);
      wrap.removeEventListener("pointerdown", onPointer);
      wrap.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [scene, cell, fontFamily, color, interactive]);

  return (
    <div
      ref={wrapRef}
      className={className}
      style={{
        position: "relative",
        overflow: "hidden",
        width: "100%",
        height: "100%",
        ...style,
      }}
    >
      <canvas
        ref={canvasRef}
        role={ariaLabel ? "img" : undefined}
        aria-label={ariaLabel}
        aria-hidden={ariaLabel ? undefined : true}
        style={{
          display: "block",
          width: "100%",
          height: "100%",
          pointerEvents: interactive ? "auto" : "none",
        }}
      />
    </div>
  );
}
