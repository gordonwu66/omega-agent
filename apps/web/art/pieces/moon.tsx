"use client";

import { useMemo } from "react";
import { AsciiCanvas } from "../engine/ascii-canvas";
import type { ArtProps } from "../engine/ascii-canvas";
import { createMoonScene } from "./scenes/moon";

export type MoonProps = ArtProps & { tint?: string };

export function Moon({ tint, ...rest }: MoonProps) {
  const scene = useMemo(() => createMoonScene({ tint }), [tint]);
  return <AsciiCanvas scene={scene} {...rest} />;
}
