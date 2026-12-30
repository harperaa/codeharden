import {
  BoxGeometry,
  type BufferGeometry,
  CylinderGeometry,
  Group,
  type Matrix4,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Rgb } from "@/lib/oklch";
import {
  BOOTH,
  CURB_H,
  DESK,
  type LayoutSeat,
  type LayoutZone,
  WALL_H,
  type WorkshopLayout,
} from "../scene/layout";
import { architecture } from "./architecture";
import { Conveyor } from "./conveyor";
import { buildDecor } from "./decor";
import { hasLaptop } from "./desk-props";
import { floorCanvas } from "./floor-paint";
import { deskFrame, deskMat, deskTop, laptop } from "./furniture";
import { buildGrounds } from "./grounds";
import { at, type Kit, setColour } from "./kit";
import type { FloorPalette } from "./palette";
import { type BoxSpec, boxes } from "./specs";
import { workshopLamps } from "./station-lights";
import { signAtlas, slatsCanvas } from "./textures";

/**
 * Floor mode's hall (#420): everything that stays put while the layout does. A concrete floor
 * with a painted pad per station, the back and left walls at full height and the front and right
 * ones as a low curb (a cutaway, no roof), the station signs, desks and laptops, the merge
 * conveyors, the repair bay's fence, the PM's glass booth, the doors, the set dressing and the
 * plinth it all stands on. Repeated parts are instanced. Rebuilt when the layout grows or the
 * theme changes.
 */

/** Planes that each show one row of a vertical atlas, merged into one geometry. */
function atlasPlanes(rows: { w: number; h: number; m: Matrix4 }[]): BufferGeometry {
  const n = rows.length;
  const parts = rows.map((r, i) => {
    const g = new PlaneGeometry(r.w, r.h);
    const uv = g.getAttribute("uv");
    for (let k = 0; k < uv.count; k++) uv.setY(k, 1 - (i + 1) / n + uv.getY(k) / n);
    g.applyMatrix4(r.m);
    return g;
  });
  const merged = mergeGeometries(parts) as BufferGeometry;
  for (const g of parts) g.dispose();
  return merged;
}

/** The hall's fixed parts by material, gathered from its sections and drawn together. */
interface Parts {
  steel: BoxSpec[];
  wood: BoxSpec[];
  dark: BoxSpec[];
}

export interface Workshop {
  group: Group;
  conveyor: Conveyor;
}

export function buildWorkshop(layout: WorkshopLayout, p: FloorPalette, kit: Kit): Workshop {
  const group = new Group();
  const unit = kit.own(new BoxGeometry(1, 1, 1));
  const { x0, x1, z0, z1 } = layout.bounds;
  const w = x1 - x0;
  const d = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const add = (...things: (Mesh | null)[]) => {
    for (const t of things) if (t) group.add(t);
  };
  const parts: Parts = { steel: [], wood: [], dark: [] };

  group.add(buildGrounds(layout, p, kit));
  group.add(architecture(layout.bounds, WALL_H, layout.zones, workshopLamps(layout), p, kit, unit));
  group.add(buildDecor(layout, p, kit, unit));

  // The floor, painted in one texture.
  const floor = new Mesh(
    kit.own(new PlaneGeometry(w, d)),
    kit.matte(null, { map: kit.canvasTexture(floorCanvas(layout, p)) }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(cx, 0.001, cz);
  floor.receiveShadow = true;
  group.add(floor);

  // The front and right walls are cut down to a curb, open at the dock door.
  const door = layout.shipDoor;
  const doorBack = door.z - door.w / 2;
  const doorFront = door.z + door.w / 2;
  const curbs = [
    { x: cx, z: z1 + 0.06, w: w + 0.24, d: 0.12 },
    { x: x1 + 0.06, z: (z0 + doorBack) / 2, w: 0.12, d: doorBack - z0 },
    { x: x1 + 0.06, z: (doorFront + z1) / 2, w: 0.12, d: z1 - doorFront },
  ];
  add(
    boxes(
      kit,
      unit,
      kit.matte(null),
      curbs.flatMap((c) => [
        { ...c, y: CURB_H / 2, h: CURB_H },
        { ...c, y: CURB_H + 0.01, h: 0.02, w: c.w + 0.02, d: c.d + 0.02 },
      ]),
      curbs.flatMap(() => [p.wall, p.edge]),
    ),
  );

  signs(layout, p, kit, group, parts);
  desks(layout, p, kit, add);
  const conveyor = new Conveyor(layout, p, kit, unit);
  group.add(conveyor.group);
  const tower = layout.signalTower;
  parts.steel.push(
    { x: tower.x, y: 0.02, z: tower.z, w: 0.2, h: 0.04, d: 0.2 },
    { x: tower.x, y: 0.5, z: tower.z, w: 0.05, h: 0.96, d: 0.05 },
  );
  fence(layout, p, kit, unit, add);
  booth(layout, p, kit, unit, parts, add);
  doors(layout, p, kit, unit, parts, add);

  const steel = kit.gloss(p.steel, { roughness: 0.38, metalness: 0.6 });
  const drum = new Mesh(kit.own(new CylinderGeometry(0.09, 0.09, door.w, 20)), steel);
  drum.rotation.x = Math.PI / 2;
  drum.position.set(x1 + 0.06, 1.08, door.z);
  add(
    drum,
    boxes(kit, unit, steel, parts.steel),
    boxes(kit, unit, kit.matte(p.wood), parts.wood),
    boxes(kit, unit, kit.matte(p.sign), parts.dark),
  );
  return { group, conveyor };
}

type Add = (...things: (Mesh | null)[]) => void;

/** Station signs on the back wall, and the booth's; their text comes from one atlas. */
function signs(layout: WorkshopLayout, p: FloorPalette, kit: Kit, group: Group, parts: Parts) {
  const { z0 } = layout.bounds;
  const { booth: b } = layout;
  const rows = layout.zones.map((zone: LayoutZone) => ({
    w: 1.24,
    h: 0.31,
    m: at((zone.x0 + zone.x1) / 2, 1.26, z0 + 0.075),
  }));
  rows.push({ w: 1.24, h: 0.31, m: at((b.x0 + b.x1) / 2, 1.26, z0 + 0.075) });
  for (const r of rows) {
    const e = r.m.elements;
    parts.dark.push({
      x: e[12] as number,
      y: e[13] as number,
      z: (e[14] as number) - 0.031,
      w: r.w + 0.05,
      h: r.h + 0.05,
      d: 0.06,
    });
  }
  const atlas = kit.canvasTexture(signAtlas([...layout.zones.map((z) => z.label), "PM BOOTH"], p));
  group.add(new Mesh(kit.own(atlasPlanes(rows)), kit.matte(null, { map: atlas })));
}

/** Every desk, with its laptop where an agent works at a computer, seated or not. */
function desks(layout: WorkshopLayout, p: FloorPalette, kit: Kit, add: Add) {
  const seats: LayoutSeat[] = [
    ...layout.seats.prep,
    ...layout.seats.bench,
    ...layout.seats.review,
    ...layout.seats.pm,
  ];
  const where: Matrix4[] = [];
  const tints: Rgb[] = [];
  const laptops: Matrix4[] = [];
  for (const seat of seats) {
    if (!seat.desk) continue;
    const m = at(seat.desk.x, seat.floorY, seat.desk.z);
    where.push(m);
    tints.push(seat.station === "bench" ? p.bench : p.desk);
    if (hasLaptop(seat.station)) laptops.push(m.clone().setPosition(deskTopOf(seat)));
  }
  const dark = kit.gloss(p.laptop, { roughness: 0.36, metalness: 0.45 });
  add(
    kit.instanced(kit.own(deskTop()), kit.gloss(null, { roughness: 0.5 }), where, tints),
    kit.instanced(
      kit.own(deskFrame()),
      kit.gloss(p.steel, { roughness: 0.42, metalness: 0.55 }),
      where,
    ),
    kit.instanced(kit.own(deskMat()), kit.matte(p.sign), laptops, undefined, {
      receive: true,
    }),
    kit.instanced(kit.own(laptop()), dark, laptops),
  );
}

/** The repair bay's fence: short posts along its back and right edges, a gap to walk in. */
function fence(layout: WorkshopLayout, p: FloorPalette, kit: Kit, unit: BoxGeometry, add: Add) {
  const { bay } = layout;
  const specs: BoxSpec[] = [];
  const tints: Rgb[] = [];
  const post = (x: number, z: number) => {
    specs.push({ x, y: 0.17, z, w: 0.05, h: 0.34, d: 0.05 });
    specs.push({ x, y: 0.35, z, w: 0.06, h: 0.04, d: 0.06 });
    tints.push(p.sign, p.hazard);
  };
  for (let x = bay.x0 + 0.15; x <= bay.x1 - 0.1; x += 0.6) post(x, bay.z0);
  for (let z = bay.z0; z <= bay.z1 - 0.65; z += 0.55) post(bay.x1, z);
  for (const y of [0.29, 0.15]) {
    specs.push(
      { x: (bay.x0 + bay.x1) / 2 + 0.07, y, z: bay.z0, w: bay.x1 - bay.x0 - 0.1, h: 0.03, d: 0.02 },
      { x: bay.x1, y, z: bay.z0 + 0.55, w: 0.02, h: 0.03, d: 1.1 },
    );
    tints.push(p.hazard, p.hazard);
  }
  add(boxes(kit, unit, kit.matte(null), specs, tints));
}

/** The PM's booth: a raised platform with glass walls on its open sides and a step up. */
function booth(
  layout: WorkshopLayout,
  p: FloorPalette,
  kit: Kit,
  unit: BoxGeometry,
  parts: Parts,
  add: Add,
) {
  const { booth: b } = layout;
  const cx = (b.x0 + b.x1) / 2;
  const cz = (b.z0 + b.z1) / 2;
  // A dark carpet inset in a steel edge.
  const top = BOOTH.h;
  parts.dark.push(
    { x: cx, y: top / 2 - 0.02, z: cz, w: BOOTH.w, h: top - 0.04, d: BOOTH.d },
    { x: cx, y: top + 0.003, z: cz, w: BOOTH.w - 0.14, h: 0.006, d: BOOTH.d - 0.14 },
  );
  parts.steel.push({ x: cx, y: top - 0.025, z: cz, w: BOOTH.w + 0.04, h: 0.05, d: BOOTH.d + 0.04 });
  parts.steel.push({ x: b.x0 + 0.45, y: 0.075, z: b.z1 + 0.15, w: 0.6, h: 0.15, d: 0.3 });
  const glassH = 0.72;
  const y = BOOTH.h + glassH / 2;
  const doorW = 0.8;
  const glass: BoxSpec[] = [
    { x: (b.x0 + doorW + b.x1) / 2, y, z: b.z1, w: b.x1 - b.x0 - doorW, h: glassH, d: 0.02 },
    { x: b.x0, y, z: cz, w: 0.02, h: glassH, d: BOOTH.d },
    { x: b.x1, y, z: cz, w: 0.02, h: glassH, d: BOOTH.d },
  ];
  for (const [x, z] of [
    [b.x0, b.z1],
    [b.x1, b.z1],
    [b.x0 + doorW, b.z1],
  ] as const)
    parts.steel.push({ x, y, z, w: 0.035, h: glassH, d: 0.035 });
  const rail = BOOTH.h + glassH;
  parts.steel.push(
    { x: (b.x0 + doorW + b.x1) / 2, y: rail, z: b.z1, w: b.x1 - b.x0 - doorW, h: 0.03, d: 0.04 },
    { x: b.x0, y: rail, z: cz, w: 0.04, h: 0.03, d: BOOTH.d },
    { x: b.x1, y: rail, z: cz, w: 0.04, h: 0.03, d: BOOTH.d },
  );
  const material = kit.own(
    new MeshStandardMaterial({
      roughness: 0.06,
      metalness: 0,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      envMapIntensity: 1.6,
    }),
  );
  setColour(material.color, p.glass);
  const mesh = boxes(kit, unit, material, glass);
  if (mesh) {
    mesh.castShadow = false;
    mesh.renderOrder = 2;
  }
  add(mesh);
}

/** Intake's roll-up door and its ticket pallet; the dock door's frame in the right wall. */
function doors(
  layout: WorkshopLayout,
  p: FloorPalette,
  kit: Kit,
  unit: BoxGeometry,
  parts: Parts,
  add: Add,
) {
  const { inDoor, pallet, countSign, shipDoor } = layout;
  const { x1, z0 } = layout.bounds;
  const slats = new Mesh(
    unit,
    kit.gloss(null, {
      map: kit.canvasTexture(slatsCanvas(p)),
      roughness: 0.45,
      metalness: 0.4,
    }),
  );
  slats.scale.set(inDoor.w, 1.05, 0.04);
  slats.position.set(inDoor.x, 0.525, z0 + 0.02);
  slats.receiveShadow = true;
  add(slats);
  for (const side of [-1, 1])
    parts.steel.push({
      x: inDoor.x + side * (inDoor.w / 2 + 0.03),
      y: 0.53,
      z: z0 + 0.05,
      w: 0.07,
      h: 1.06,
      d: 0.1,
    });
  const px = (pallet.x0 + pallet.x1) / 2;
  const pz = (pallet.z0 + pallet.z1) / 2;
  const pw = pallet.x1 - pallet.x0;
  const pd = pallet.z1 - pallet.z0;
  // A pallet: three runners under five boards.
  for (const k of [-0.42, 0, 0.42])
    parts.wood.push({ x: px, y: 0.035, z: pz + k * pd, w: pw, h: 0.07, d: 0.09 });
  for (let i = 0; i < 6; i++)
    parts.wood.push({
      x: pallet.x0 + ((i + 0.5) * pw) / 6,
      y: 0.09,
      z: pz,
      w: pw / 6 - 0.035,
      h: 0.035,
      d: pd,
    });
  parts.steel.push(
    { x: countSign.x, y: 0.4, z: countSign.z, w: 0.04, h: 0.8, d: 0.04 },
    { x: countSign.x, y: 0.012, z: countSign.z, w: 0.2, h: 0.024, d: 0.2 },
  );
  for (const side of [-1, 1])
    parts.steel.push({
      x: x1 + 0.06,
      y: 0.6,
      z: shipDoor.z + (side * shipDoor.w) / 2,
      w: 0.1,
      h: 1.2,
      d: 0.1,
    });
  parts.dark.push({ x: x1 + 0.06, y: 1.22, z: shipDoor.z, w: 0.16, h: 0.14, d: shipDoor.w + 0.12 });
  // The dock's sill, level with the floor.
  parts.steel.push({
    x: x1 + 0.13,
    y: -0.012,
    z: shipDoor.z,
    w: 0.34,
    h: 0.04,
    d: shipDoor.w - 0.1,
  });
}

/** The point on a desk's top at its centre. */
function deskTopOf(seat: LayoutSeat): Vector3 {
  const desk = seat.desk as { x: number; z: number };
  return new Vector3(desk.x, seat.floorY + DESK.h, desk.z);
}
