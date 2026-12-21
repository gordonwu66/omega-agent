"use client";

import { useMemo } from "react";
import { AsciiCanvas, type ArtProps } from "../engine/ascii-canvas";
import { createGalaxyScene } from "./scenes/galaxy";

export function Galaxy(props: ArtProps) {
  const scene = useMemo(createGalaxyScene, []);
  return (
    <AsciiCanvas
      scene={scene}
      cell={6}
      ariaLabel="An ASCII spiral galaxy rotating around a bright core"
      {...props}
    />
  );
}
