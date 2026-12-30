import type { BoxGeometry, Material } from "three";
import type { Rgb } from "@/lib/oklch";
import { at, type Kit } from "./kit";

/** A box: centre and size, with an optional turn around y. */
export interface BoxSpec {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  turn?: number;
}

/** Many boxes in one draw call: a unit cube scaled per instance. */
export function boxes(
  kit: Kit,
  unit: BoxGeometry,
  material: Material,
  specs: readonly BoxSpec[],
  colours?: readonly Rgb[],
) {
  return kit.instanced(
    unit,
    material,
    specs.map((b) => at(b.x, b.y, b.z, b.turn ?? 0, [b.w, b.h, b.d])),
    colours,
  );
}
