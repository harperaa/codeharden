import type { BufferGeometry } from "three";
import { BoxGeometry, CylinderGeometry, SphereGeometry } from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { DESK } from "../scene/layout";
import { merged, placed } from "./shapes";

/**
 * The hall's repeated furniture as geometries (#476), one per material so each is a single
 * instanced draw: a desk's top and its frame, a laptop, a crate, a potted plant. Edges are
 * softened by one small bevel, enough to catch the light; origins are on the floor or the desk
 * top they stand on.
 */

/** A box with softened edges, centred on the origin. */
export function soft(w: number, h: number, d: number, r: number, segments = 1): BufferGeometry {
  return new RoundedBoxGeometry(w, h, d, segments, r);
}

const TOP_H = 0.045;

/** A desk's top, its surface at `DESK.h`. */
export const deskTop = (): BufferGeometry =>
  soft(DESK.w, TOP_H, DESK.d, 0.014).translate(0, DESK.h - TOP_H / 2, 0);

/** A desk's frame: two side panels on feet and a modesty panel toward the front. */
export function deskFrame(): BufferGeometry {
  const h = DESK.h - TOP_H;
  const x = DESK.w / 2 - 0.07;
  return merged([
    ...[-1, 1].flatMap((side) => [
      placed(new BoxGeometry(0.035, h - 0.02, 0.09), side * x, h / 2 + 0.01, 0.12),
      placed(new BoxGeometry(0.035, h - 0.02, 0.05), side * x, h / 2 + 0.01, -0.16),
      placed(soft(0.055, 0.026, DESK.d - 0.06, 0.01), side * x, 0.013, 0),
    ]),
    placed(new BoxGeometry(2 * x, h * 0.62, 0.016), 0, h * 0.66, 0.15),
  ]);
}

/** The lid's tilt, and where its back's middle is over the desk top (for its light). */
export const LID = { tilt: 0.24, w: 0.31, h: 0.135, z: 0.085 } as const;

/** An open laptop on a dark mat, seen from behind its lid; the origin is on the desk top. */
export function laptop(): BufferGeometry {
  const lid = soft(LID.w, LID.h, 0.012, 0.0055).translate(0, LID.h / 2, 0);
  return merged([
    placed(soft(0.31, 0.016, 0.2, 0.0065), 0, 0.011, -0.02),
    placed(lid, 0, 0.014, LID.z, [LID.tilt, 0, 0]),
  ]);
}

/** The mat a laptop and its owner's hands rest on. */
export const deskMat = (): BufferGeometry =>
  new BoxGeometry(0.46, 0.004, 0.32).translate(0, 0.002, -0.03);

/** A crate of unit size with slats and corner posts proud of its sides. */
export function crate(): BufferGeometry {
  const parts: BufferGeometry[] = [new BoxGeometry(0.94, 0.94, 0.94)];
  for (const y of [-0.42, 0.42])
    for (const side of [-1, 1]) {
      parts.push(placed(new BoxGeometry(1, 0.14, 0.05), 0, y, side * 0.475));
      parts.push(placed(new BoxGeometry(0.05, 0.14, 0.9), side * 0.475, y, 0));
    }
  for (const sx of [-1, 1])
    for (const sz of [-1, 1])
      parts.push(placed(new BoxGeometry(0.13, 0.72, 0.13), sx * 0.435, 0, sz * 0.435));
  return merged(parts);
}

/** A plant's pot, and its leaves: a few overlapping soft clumps. */
export const plantPot = (): BufferGeometry =>
  merged([
    placed(new CylinderGeometry(0.13, 0.1, 0.2, 18), 0, 0.1, 0),
    placed(new CylinderGeometry(0.14, 0.14, 0.03, 18), 0, 0.195, 0),
  ]);

export function plantLeaves(): BufferGeometry {
  const clump = (x: number, y: number, z: number, r: number) =>
    placed(new SphereGeometry(r, 9, 6), x, y, z, undefined, [1, 1.25, 1]);
  return merged([
    clump(0, 0.36, 0, 0.13),
    clump(-0.09, 0.27, 0.05, 0.1),
    clump(0.1, 0.29, 0.03, 0.1),
    clump(0.02, 0.27, -0.09, 0.09),
    clump(0.04, 0.48, 0.02, 0.075),
  ]);
}
