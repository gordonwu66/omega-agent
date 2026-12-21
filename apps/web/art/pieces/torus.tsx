"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createTorusScene } from "./scenes/torus";

export type TorusProps = ArtProps & { speed?: number };

export function Torus({ speed, ...rest }: TorusProps) {
  const scene = useMemo(() => createTorusScene({ speed }), [speed]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
