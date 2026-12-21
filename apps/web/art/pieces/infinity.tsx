"use client";

import { useMemo } from "react";
import { AsciiCanvas, type ArtProps } from "../engine/ascii-canvas";
import { createInfinityScene } from "./scenes/infinity";

export function InfinityKnot(props: ArtProps) {
  const scene = useMemo(createInfinityScene, []);
  return (
    <AsciiCanvas
      scene={scene}
      cell={6}
      ariaLabel="A twisting ASCII infinity knot with traveling highlights"
      {...props}
    />
  );
}
