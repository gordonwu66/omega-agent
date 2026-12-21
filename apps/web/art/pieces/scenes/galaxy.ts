import { fbm2 } from "../../engine/noise";
import { smoothstep } from "../../engine/palette";
import { diskScene } from "./monochrome";

function project(x: number, y: number) {
  const v = y / 0.49;
  const radius = Math.hypot(x, v);
  if (radius > 1) return null;
  const azimuth = Math.atan2(v, x);
  return {
    radius,
    azimuth,
    spiral: azimuth + 2.8 * Math.log(radius + 0.125),
    falloff: 1 - smoothstep(0.59, 1, radius),
    core: 1.05 * Math.exp(-47 * (x * x + 2.2 * y * y)),
  };
}

/** Two logarithmic arms with star-forming knots and a pair of dust lanes. */
export function createGalaxyScene() {
  return diskScene(-0.365, project, (cell, angle) => {
    const theta = cell.azimuth - angle;
    const x = cell.radius * Math.cos(theta);
    const y = cell.radius * Math.sin(theta);
    const dust = fbm2(9 * x, 9 * y, 3) - 0.5;
    const phase = 2 * (cell.spiral - angle) + 0.89 * dust;
    const arm = 0.5 + 0.5 * Math.cos(phase);
    const lane = 0.5 + 0.5 * Math.cos(phase - 1.73);
    const light = 0.025 + 0.96 * arm ** 3 + 0.42 * lane ** 10;
    return cell.core + cell.falloff * light * (0.95 + 1.45 * dust);
  });
}
