import type { Vec3 } from "../scene/math";
import type { MeshBuilder } from "./mesh-builder";

const SIDES = [-1, 1] as const;

/** A column of four angles laced together, so light comes through it. */
export function lacedColumn(
  b: MeshBuilder,
  [x, bottom, z]: Vec3,
  top: number,
  width: number,
  depth: number,
  step = 2.2,
  angle = 0.34,
): void {
  const h = angle / 2;
  for (const sx of SIDES)
    for (const sz of SIDES) {
      const cx = x + (sx * width) / 2;
      const cz = z + (sz * depth) / 2;
      b.span([cx - h, bottom, cz - h], [cx + h, top, cz + h]);
    }
  let lean = 1;
  for (let y = bottom; y < top - 0.5; y += step) {
    const up = Math.min(top, y + step);
    lean = -lean;
    for (const s of SIDES) {
      const cz = z + (s * depth) / 2;
      const cx = x + (s * width) / 2;
      b.bar([x + (lean * width) / 2, y, cz], [x - (lean * width) / 2, up, cz], 0.16, 0.12);
      b.bar([cx, y, z + (lean * depth) / 2], [cx, up, z - (lean * depth) / 2], 0.12, 0.16);
    }
  }
}
