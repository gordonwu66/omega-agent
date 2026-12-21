"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createRainScene } from "./scenes/rain";

export type RainProps = ArtProps & { speed?: number; density?: number };

export function Rain({ speed, density, ...rest }: RainProps) {
  const scene = useMemo(
    () => createRainScene({ speed, density }),
    [speed, density],
  );
  return <AsciiCanvas scene={scene} {...rest} />;
}
