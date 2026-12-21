"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createEclipseScene } from "./scenes/eclipse";

export type EclipseProps = ArtProps & { tint?: string };

export function Eclipse({ tint, ...rest }: EclipseProps) {
  const scene = useMemo(() => createEclipseScene({ tint }), [tint]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
