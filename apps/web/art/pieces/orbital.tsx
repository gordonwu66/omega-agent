"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createOrbitalScene } from "./scenes/orbital";

export type OrbitalProps = ArtProps & { speed?: number };

export function Orbital({ speed, ...rest }: OrbitalProps) {
  const scene = useMemo(() => createOrbitalScene({ speed }), [speed]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
