import type { BufferGeometry } from "three";
import type { Vec3 } from "../scene/math";
import { HALL, LAMP } from "../scene/plan";
import { lacedColumn } from "./laced-column";
import { MATERIAL, MeshBuilder } from "./mesh-builder";

const { centre, tracks, doorWidth, doorHeight } = HALL;
const { machine, concrete, pale, steel, cable } = MATERIAL;
const SIDES = [-1, 1] as const;

/** Plan: one great arch the work passes under. */
export function arch(b: MeshBuilder, z: number): void {
  const radius = 17.4;
  const spring = 7;
  const segments = 22;
  const at = (k: number, r: number, dz = 0): Vec3 => {
    const angle = Math.PI * (k / segments);
    return [centre + Math.cos(angle) * r, spring + Math.sin(angle) * r * 0.98, z + dz];
  };
  for (const s of SIDES) {
    const x = centre + s * radius;
    b.span([x - 1.3, 0, z - 2.4], [x + 1.3, spring, z + 2.4], machine);
    b.box(x, 0.7, z, 4.4, 1.4, 6.6, concrete);
  }
  for (let k = 0; k < segments; k++) {
    b.bar(at(k, radius), at(k + 1.04, radius), 3.4, 1.9, machine);
    for (const dz of [1.9, -1.9])
      b.bar(at(k, radius - 1.3, dz), at(k + 1.04, radius - 1.3, dz), 0.5, 0.9);
    b.bar(at(k, radius + 1.2), at(k, radius - 2), 0.35, 4.6);
  }
  b.span([centre - 9.5, 19.2, z + 1.2], [centre + 9.5, 22.9, z + 2.6], machine);
  for (const x of tracks) {
    b.span([x - 0.35, 12.6, z - 0.3], [x + 0.35, 20, z + 0.3]);
    b.box(x, 12.2, z, 3.4, 0.9, 1.6, machine);
  }
}

/** Build: the forge, the heaviest thing in the hall. Its tools are separate, because they move. */
export function forge(b: MeshBuilder, z: number): void {
  for (const s of SIDES) {
    const x = centre + s * 17.2;
    b.box(x, 1.2, z, 7.6, 2.4, 12, concrete);
    for (const dz of [-3.6, 3.6]) lacedColumn(b, [x, 2.4, z + dz], 25, 4.4, 2.8, 3.2, 0.62);
    b.box(x, 9, z, 3.6, 5.2, 9.6, machine).box(x, 17.4, z, 4.6, 2.2, 10.8, machine);
    b.pipe([x - s * 2.8, 2, z + 5.6], [x - s * 2.8, 21, z + 5.6], 0.42, steel, 14);
    b.pipe([x - s * 1.7, 2, z + 5.9], [x - s * 1.7, 21, z + 5.9], 0.24, steel, 10);
  }
  b.span([centre - 19.6, 20.9, z - 4], [centre + 19.6, 26.2, z + 4], machine);
  b.span([centre - 20.4, 26.2, z - 4.8], [centre + 20.4, 26.9, z + 4.8]);
  b.span([centre - 20, 20.4, z - 4.5], [centre + 20, 21, z + 4.5]);
  // Ribs, except where the beam carries its name.
  for (let k = -9; k <= 9; k++)
    if (Math.abs(k) > 5) b.box(centre + k * 2.1, 23.6, z + 4.15, 0.3, 5.2, 0.4);
}

/** One set of the forge's tools: a ram with two arms. Up in the beam at rest, down over work. */
export function toolGeometry(): BufferGeometry {
  const b = new MeshBuilder();
  b.span([-1.5, 12.2, -1.5], [1.5, 21.6, 1.5], machine).box(0, 11.7, 0, 4.6, 1.3, 4.2, machine);
  for (const s of SIDES) {
    b.pipe([s * 1.9, 11.6, 0.9], [s * 1.9, 21.6, 0.9], 0.24, pale, 10);
    b.bar([s * 2, 11.6, -0.6], [s * 4.9, 10.4, 0.4], 0.8, 0.7, machine);
    b.bar([s * 4.9, 10.8, 0.4], [s * 4.4, 7.6, 1.2], 0.6, 0.6, machine);
    b.pipe([s * 4.4, 7.8, 1.2], [s * 3.8, 6.4, 1.4], 0.3, pale, 10, 0.1);
  }
  return b.geometry();
}

/** Review: a row of slender gauges, all the same, exactly spaced. */
export function gauges(b: MeshBuilder, z: number): void {
  for (let k = 0; k < 5; k++) {
    const at = z + 9 - k * 4.5;
    for (const s of SIDES) {
      b.box(centre + s * 15.6, 11, at, 0.8, 22, 0.8, machine);
      b.box(centre + s * 15.6, 0.4, at, 2, 0.8, 1.8, concrete);
    }
    // The first beam is deep: it carries the name.
    b.box(centre, 22, at, 32, k ? 0.9 : 3, 0.8, machine);
    for (const x of tracks)
      for (const s of SIDES) {
        b.box(x + s * 4.6, 18.8, at, 0.22, 5.6, 0.3);
        b.box(x + s * 4.2, 16.1, at, 1, 0.2, 0.3);
      }
  }
}

/** The last frame before the door. */
export function gate(b: MeshBuilder, z: number): void {
  for (const s of SIDES) lacedColumn(b, [centre + s * 16.4, 0, z], 22, 1.8, 1.8, 2.4, 0.4);
  b.box(centre, 22.6, z, 35, 1.4, 2).box(centre, 20.6, z, 35, 0.4, 0.8);
  for (let k = -8; k < 8; k++) {
    const [from, to] = k % 2 ? [20.6, 22] : [22, 20.6];
    b.bar([centre + k * 2.1, from, z], [centre + (k + 1) * 2.1, to, z], 0.18, 0.18);
  }
}

/** The little door in the great one, from its middle seam: the size of a person. */
export const LITTLE_DOOR = { left: -9.4, right: -8.3, height: 2.2 };

/** One leaf of the great door, with its free edge at x = 0. The left one has the little door in it. */
export function leafGeometry(side: -1 | 1): BufferGeometry {
  const b = new MeshBuilder();
  const width = doorWidth / 2;
  if (side < 0) {
    const { left, right, height } = LITTLE_DOOR;
    b.span([-width, 0, 0], [left, doorHeight, -1.2], machine);
    b.span([right, 0, 0], [0, doorHeight, -1.2], machine);
    b.span([left, height, 0], [right, doorHeight, -1.2], machine);
    b.span([left, 0, -0.5], [right, height, -1.2]);
    b.span([left - 0.12, 0, 0.12], [left, height + 0.14, 0]);
    b.span([right, 0, 0.12], [right + 0.12, height + 0.14, 0]);
    b.span([left - 0.12, height, 0.12], [right + 0.12, height + 0.14, 0]);
  } else b.span([0, 0, 0], [width, doorHeight, -1.2], machine);
  for (let k = 0; k <= 5; k++) {
    const x = side * (0.35 + (k * (width - 0.7)) / 5);
    const overLittleDoor = side < 0 && x > -10.4 && x < -7.6;
    const lift = overLittleDoor ? 2 : 0;
    b.box(x, doorHeight / 2 + lift, 0.3, 0.5, doorHeight - lift * 2, 0.6);
  }
  for (const y of [4.6, 20.4, 26.4]) b.box((side * width) / 2, y, 0.2, width, 0.55, 0.4);
  return b.geometry();
}

/** The lamp over what waits for you. Its origin is the pivot it swings from. */
export function lampGeometry(): BufferGeometry {
  const b = new MeshBuilder();
  const y = -LAMP.drop;
  b.box(0, y / 2 + 0.9, 0, 0.09, -y - 1.6, 0.09, cable);
  b.pipe([0, y + 0.55, 0], [0, y + 1.5, 0], 0.34, machine, 14, 0.2);
  b.pipe([0, y - 0.35, 0], [0, y + 0.75, 0], 1.75, machine, 26, 0.36);
  return b.geometry();
}
