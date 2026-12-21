"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createTerrainScene } from "./scenes/terrain";

export type TerrainProps = ArtProps & { speed?: number };

export function Terrain({ speed, ...rest }: TerrainProps) {
  const scene = useMemo(() => createTerrainScene({ speed }), [speed]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
