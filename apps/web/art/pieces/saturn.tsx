"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createSaturnScene } from "./scenes/saturn";

export type SaturnProps = ArtProps & {
  tint?: string;
  tilt?: number;
  roll?: number;
  speed?: number;
};

export function Saturn({ tint, tilt, roll, speed, ...rest }: SaturnProps) {
  const scene = useMemo(
    () => createSaturnScene({ tint, tilt, roll, speed }),
    [tint, tilt, roll, speed],
  );
  return <AsciiCanvas scene={scene} {...rest} />;
}
