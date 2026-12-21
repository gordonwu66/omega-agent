"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createOrreryScene } from "./scenes/orrery";

export type OrreryProps = ArtProps & { tint?: string };

export function Orrery({ tint, ...rest }: OrreryProps) {
  const scene = useMemo(() => createOrreryScene({ tint }), [tint]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
