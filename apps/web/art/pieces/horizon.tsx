"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createHorizonScene } from "./scenes/horizon";

export type HorizonProps = ArtProps & { tint?: string };

export function Horizon({ tint, ...rest }: HorizonProps) {
  const scene = useMemo(() => createHorizonScene({ tint }), [tint]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
