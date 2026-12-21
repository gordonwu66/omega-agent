import { smoothstep } from "../../engine/palette";
import { diskScene } from "./monochrome";

function project(x: number, y: number) {
  const r = Math.hypot(x, y);
  const side = Math.abs(x);

  // Thin front edge of the disk. The far side wraps above the shadow,
  // with a much narrower secondary image below it.
  const offset = y - 0.09 * (1 - x * x);
  const width = 0.08 + 0.096 * side;
  const band = offset / width;
  const disk =
    (1 - smoothstep(0.12, 1.22, Math.abs(band))) *
    (1 - smoothstep(0.58, 1.05, side));
  const arc = (r - 0.315) / (y < 0 ? 0.235 : 0.125);
  const lens =
    smoothstep(-0.1, 0.12, arc) *
    (1 - smoothstep(0.1, 1, arc)) *
    smoothstep(0.015, 0.16, Math.abs(y)) *
    (y < 0 ? 1 : 0.75);
  const rim = 1 - smoothstep(0.004, 0.04, Math.abs(r - 0.3));
  if (disk + lens + rim < 0.02) return null;

  // Brighten the approaching side. Keep the central void completely black.
  const boost = 0.96 - 0.23 * Math.tanh(4 * x);
  const angle = Math.atan2(y, x);
  return {
    disk: disk * boost,
    lens: lens * boost,
    rim: rim * 0.66,
    streak: 5 * x + 2.1 * band,
    orbit: 3 * angle + arc,
    lanes: 0.81 + 0.19 * Math.cos(15 * band),
    rings: 0.8 + 0.2 * Math.sin(21 * arc + 0.8 * Math.sin(3 * angle)),
  };
}

export function createBlackHoleScene() {
  return diskScene(0.29, project, (cell, angle) => {
    const flow = cell.streak - 3 * angle;
    const orbit = cell.orbit + 2 * angle;
    const disk =
      cell.disk * cell.lanes *
      (1 + 0.22 * Math.sin(3 * flow) + 0.12 * Math.cos(7 * flow + angle));
    const lens =
      cell.lens * cell.rings *
      (1 + 0.24 * Math.cos(3 * orbit) + 0.12 * Math.sin(7 * orbit - angle));
    return disk + lens + cell.rim;
  });
}
