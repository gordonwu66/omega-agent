"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createPulseScene } from "./scenes/pulse";

export type PulseProps = ArtProps & { speed?: number };

export function Pulse({ speed, ...rest }: PulseProps) {
  const scene = useMemo(() => createPulseScene({ speed }), [speed]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
