"use client";

import { useMemo } from "react";
import { AsciiCanvas, type ArtProps } from "../engine/ascii-canvas";
import { createBlackHoleScene } from "./scenes/black-hole";

export function BlackHole(props: ArtProps) {
  const scene = useMemo(createBlackHoleScene, []);
  return (
    <AsciiCanvas
      scene={scene}
      cell={6}
      ariaLabel="A glowing ASCII disk curving around a black hole"
      {...props}
    />
  );
}
