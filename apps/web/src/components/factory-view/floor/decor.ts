import { type BoxGeometry, Group } from "three";
import type { Rgb } from "@/lib/oklch";
import type { LayoutZone, WorkshopLayout } from "../scene/layout";
import { plantLeaves, plantPot } from "./furniture";
import { APRON, PLINTH_Y } from "./grounds";
import { at, type Kit } from "./kit";
import type { FloorPalette } from "./palette";
import { type BoxSpec, boxes } from "./specs";

/**
 * Set dressing along the back wall (#476), so each station looks like the place its work is done:
 * filing cabinets at Prep, a tool wall at Build, a board of checked sheets at Review, the drive
 * cabinet of the conveyor at Merge and the shipping rack at Ship, with a plant here and there.
 * None of it moves, lights up or counts anything (the rack's crates are live props), so it never
 * reads as work. Everything keeps within `REACH` of the wall, out of the walkers' way.
 */

export const REACH = 0.32;
/** The shipping rack: its depth, and where its shelves are. */
export const RACK = { d: 0.42, shelves: [0.1, 0.56] } as const;

type Add = (rgb: Rgb, spec: BoxSpec) => void;

const shade = (rgb: Rgb, k: number): Rgb => [rgb[0] * k, rgb[1] * k, rgb[2] * k];

/** Drawer units side by side, with a few binders standing on them. */
function cabinets(zone: LayoutZone, z0: number, p: FloorPalette, add: Add): void {
  const n = Math.max(2, Math.floor((zone.x1 - zone.x0) / 0.48));
  const w = (zone.x1 - zone.x0) / n;
  const body = shade(p.steel, p.dark ? 0.62 : 0.86);
  for (let i = 0; i < n; i++) {
    const x = zone.x0 + (i + 0.5) * w;
    add(body, { x, y: 0.24, z: z0 + 0.15, w: w - 0.03, h: 0.48, d: 0.28 });
    for (const y of [0.13, 0.35]) {
      add(shade(body, 1.18), { x, y, z: z0 + 0.292, w: w - 0.08, h: 0.19, d: 0.012 });
      add(p.sign, { x, y: y + 0.04, z: z0 + 0.302, w: 0.1, h: 0.018, d: 0.014 });
    }
  }
  const books: Rgb[] = [shade(p.blueprint, 0.85), p.paper, shade(p.wood, 0.8), shade(p.steel, 0.9)];
  for (let i = 0; i < 9; i++) {
    const h = 0.15 + ((i * 7) % 4) * 0.014;
    add(books[(i * 5) % books.length] as Rgb, {
      x: zone.x0 + 0.1 + i * 0.05,
      y: 0.48 + h / 2,
      z: z0 + 0.13,
      w: 0.042,
      h,
      d: 0.13,
    });
  }
}

/** A tool wall: a board with outlines of tools, over a shelf of part bins. */
function toolWall(zone: LayoutZone, z0: number, p: FloorPalette, add: Add): void {
  const x = (zone.x0 + zone.x1) / 2;
  const w = Math.min(2.3, zone.x1 - zone.x0 - 0.5);
  add(shade(p.wood, 0.72), { x, y: 0.83, z: z0 + 0.03, w, h: 0.46, d: 0.03 });
  const tool = shade(p.chrome, 0.86);
  const left = x - w / 2;
  const n = Math.floor(w / 0.24);
  for (let i = 0; i < n; i++) {
    const tx = left + 0.17 + i * 0.24;
    const kind = i % 4;
    const z = z0 + 0.055;
    if (kind === 0) {
      add(shade(p.wood, 1.05), { x: tx, y: 0.77, z, w: 0.025, h: 0.24, d: 0.02 });
      add(tool, { x: tx, y: 0.91, z, w: 0.12, h: 0.05, d: 0.03 });
    } else if (kind === 1) {
      add(tool, { x: tx, y: 0.82, z, w: 0.028, h: 0.26, d: 0.015 });
      add(tool, { x: tx, y: 0.96, z, w: 0.07, h: 0.035, d: 0.015 });
      add(tool, { x: tx, y: 0.69, z, w: 0.055, h: 0.035, d: 0.015 });
    } else if (kind === 2) {
      add(shade(p.red, 0.8), { x: tx, y: 0.92, z, w: 0.036, h: 0.1, d: 0.03 });
      add(tool, { x: tx, y: 0.79, z, w: 0.014, h: 0.17, d: 0.012 });
    } else {
      add(tool, { x: tx, y: 0.87, z, w: 0.13, h: 0.075, d: 0.01 });
      add(shade(p.blueprint, 0.9), { x: tx + 0.045, y: 0.79, z, w: 0.035, h: 0.11, d: 0.025 });
    }
  }
  add(p.steel, { x, y: 0.42, z: z0 + 0.12, w, h: 0.025, d: 0.22 });
  const bins: Rgb[] = [shade(p.blueprint, 0.9), shade(p.wood, 0.95), shade(p.steel, 0.8)];
  for (let i = 0; i < Math.floor(w / 0.3); i++)
    add(bins[i % bins.length] as Rgb, {
      x: left + 0.17 + i * 0.3,
      y: 0.485,
      z: z0 + 0.12,
      w: 0.22,
      h: 0.1,
      d: 0.17,
    });
}

/** A framed board with sheets pinned to it, over a narrow bench. */
function sheets(zone: LayoutZone, z0: number, p: FloorPalette, add: Add): void {
  const x = (zone.x0 + zone.x1) / 2;
  const w = Math.min(2, zone.x1 - zone.x0 - 0.7);
  add(p.sign, { x, y: 0.84, z: z0 + 0.025, w: w + 0.05, h: 0.5, d: 0.03 });
  add(shade(p.wood, 0.6), { x, y: 0.84, z: z0 + 0.042, w, h: 0.45, d: 0.01 });
  const n = Math.floor(w / 0.24);
  for (let i = 0; i < n; i++) {
    const sx = x - w / 2 + (i + 0.5) * (w / n);
    const y = 0.84 + ((i * 3) % 3) * 0.02 - 0.02;
    add(shade(p.paper, 0.9), { x: sx, y, z: z0 + 0.05, w: 0.17, h: 0.24, d: 0.006 });
    for (const [j, len] of [0.11, 0.08, 0.1, 0.06].entries())
      add(shade(p.steel, 0.75), {
        x: sx - (0.12 - len) / 2,
        y: y + 0.07 - j * 0.042,
        z: z0 + 0.0545,
        w: len,
        h: 0.011,
        d: 0.003,
      });
  }
  add(shade(p.desk, 0.9), { x, y: 0.4, z: z0 + 0.13, w: w + 0.1, h: 0.03, d: 0.24 });
  for (const side of [-1, 1])
    add(p.steel, { x: x + side * (w / 2 - 0.05), y: 0.2, z: z0 + 0.13, w: 0.03, h: 0.38, d: 0.2 });
}

/** The conveyor's drive cabinet, with pipes up to the beam and along the wall. */
function drive(zone: LayoutZone, z0: number, p: FloorPalette, add: Add): void {
  const x = zone.x0 + 0.75;
  const body = shade(p.steel, p.dark ? 0.7 : 0.9);
  for (const [i, w] of [0.62, 0.42].entries()) {
    const cx = x + i * 0.56;
    const h = i === 0 ? 0.92 : 0.7;
    add(body, { x: cx, y: h / 2, z: z0 + 0.14, w, h, d: 0.26 });
    add(shade(body, 1.16), {
      x: cx,
      y: h / 2 + 0.02,
      z: z0 + 0.274,
      w: w - 0.08,
      h: h - 0.14,
      d: 0.012,
    });
    add(p.sign, { x: cx + w / 2 - 0.08, y: h * 0.55, z: z0 + 0.286, w: 0.025, h: 0.12, d: 0.014 });
    for (let k = 0; k < 4; k++)
      add(p.sign, { x: cx, y: 0.12 + k * 0.032, z: z0 + 0.282, w: w - 0.2, h: 0.012, d: 0.008 });
  }
  const pipe = shade(p.steel, 1.02);
  add(pipe, { x: x - 0.14, y: 1.2, z: z0 + 0.09, w: 0.05, h: 0.6, d: 0.05 });
  add(pipe, { x: x - 0.02, y: 1.2, z: z0 + 0.09, w: 0.03, h: 0.6, d: 0.03 });
  const end = zone.x1 - 0.1;
  for (const [y, t] of [
    [0.62, 0.05],
    [0.7, 0.03],
  ] as const) {
    add(pipe, { x: (x + 0.75 + end) / 2, y, z: z0 + 0.07, w: end - x - 0.75, h: t, d: t });
    add(p.sign, { x: end - 0.4, y, z: z0 + 0.07, w: 0.05, h: t + 0.03, d: t + 0.03 });
  }
}

/** The shipping rack: posts and shelves. What stands on it are today's merges. */
function rack(zone: LayoutZone, z0: number, p: FloorPalette, add: Add): void {
  const w = zone.x1 - zone.x0 - 0.1;
  const x = (zone.x0 + zone.x1) / 2;
  const z = z0 + 0.04 + RACK.d / 2;
  for (const sx of [-1, 0, 1])
    for (const sz of [-1, 1])
      add(p.steel, {
        x: x + sx * (w / 2 - 0.02),
        y: 0.5,
        z: z + sz * (RACK.d / 2 - 0.02),
        w: 0.04,
        h: 1,
        d: 0.04,
      });
  for (const y of RACK.shelves) {
    add(shade(p.wood, 0.82), { x, y: y - 0.015, z, w: w - 0.04, h: 0.025, d: RACK.d - 0.02 });
    for (const sz of [-1, 1])
      add(shade(p.steel, 0.92), {
        x,
        y: y - 0.02,
        z: z + sz * (RACK.d / 2 - 0.012),
        w,
        h: 0.05,
        d: 0.024,
      });
  }
}

const DRESS: Partial<
  Record<LayoutZone["id"], (z: LayoutZone, z0: number, p: FloorPalette, add: Add) => void>
> = {
  prep: cabinets,
  bench: toolWall,
  review: sheets,
  merge: drive,
  ship: rack,
};

export function buildDecor(
  layout: WorkshopLayout,
  p: FloorPalette,
  kit: Kit,
  unit: BoxGeometry,
): Group {
  const group = new Group();
  const { z0, z1, x1 } = layout.bounds;
  const specs: BoxSpec[] = [];
  const tints: Rgb[] = [];
  const add: Add = (rgb, spec) => {
    specs.push(spec);
    tints.push(rgb);
  };
  for (const zone of layout.zones) DRESS[zone.id]?.(zone, z0, p, add);

  // Bollards guard the dock door outside.
  const door = layout.shipDoor;
  for (const side of [-1, 1]) {
    const at = { x: x1 + 0.42, z: door.z + side * (door.w / 2 + 0.14), w: 0.09, d: 0.09 };
    add(p.hazard, { ...at, y: PLINTH_Y + 0.21, h: 0.42 });
    for (const y of [0.14, 0.3])
      add(p.sign, { ...at, y: PLINTH_Y + y, h: 0.06, w: 0.094, d: 0.094 });
  }
  const solid = boxes(kit, unit, kit.matte(null), specs, tints);
  if (solid) group.add(solid);

  // Plants: in the walkways by the wall, and at the front corners outside.
  const spots: [number, number, number, number][] = layout.zones
    .filter((zone) => zone.id === "bench" || zone.id === "merge")
    .map((zone) => [zone.x1 + 0.24, 0, z0 + 0.2, 1]);
  const front = z1 + APRON.front - 0.4;
  for (const [x, k] of [
    [layout.bounds.x0 + 0.05, 1.25],
    [layout.bounds.x0 + 0.5, 0.95],
    [x1 + 0.35, 1.25],
  ] as const)
    spots.push([x, PLINTH_Y, front, k]);
  const where = spots.map(([x, y, z, k], i) => at(x, y, z, i * 1.9, [k, k, k]));
  const pots = kit.instanced(kit.own(plantPot()), kit.matte(shade(p.paper, 0.72)), where);
  const leaves = kit.instanced(
    kit.own(plantLeaves()),
    kit.matte(null),
    where,
    spots.map((_, i) => shade(p.leaf, 0.9 + (i % 3) * 0.1)),
  );
  if (pots) group.add(pots);
  if (leaves) group.add(leaves);
  return group;
}
