"use client";

import { useMemo } from "react";
import { AsciiCanvas, type ArtProps } from "../engine/ascii-canvas";
import { createSaturnMonoScene } from "./scenes/saturn-mono";

export function SaturnMono(props: ArtProps) {
  const scene = useMemo(createSaturnMonoScene, []);
  return (
    <AsciiCanvas
      scene={scene}
      cell={10}
      ariaLabel="Monochrome ASCII Saturn rotating on a tilted axis"
      {...props}
    />
  );
}
