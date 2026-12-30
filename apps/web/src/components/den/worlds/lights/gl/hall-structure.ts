import type { BufferGeometry } from "three";
import type { Vec3 } from "../scene/math";
import { HALL } from "../scene/plan";
import { arch, forge, gate, gauges } from "./hall-stations";
import { lacedColumn } from "./laced-column";
import { MATERIAL, MeshBuilder } from "./mesh-builder";

const { centre, columns, walls, door, doorWidth, doorHeight, tracks } = HALL;
const SIDES = [-1, 1] as const;
/** The hall starts a little behind you. */
const NEAR = 14;
/** Every twelve metres a pair of columns and a roof truss. */
const BAYS = Array.from({ length: 17 }, (_, k) => 4 - 12 * k);

export function hallGeometry(): BufferGeometry {
  const b = new MeshBuilder();
  shell(b);
  frame(b);
  floorTracks(b);
  arch(b, HALL.plan);
  forge(b, HALL.build);
  gauges(b, HALL.review);
  gate(b, HALL.merge);
  dressing(b);
  return b.geometry();
}

/** Floor, walls, roof, and the end wall around the door. */
function shell(b: MeshBuilder): void {
  const { concrete, machine, floor } = MATERIAL;
  b.quad([centre, 0, -90], [0, 0, 1], [1, 0, 0], 120, walls + 1, floor);
  for (const s of SIDES) {
    const x = centre + s * walls;
    b.span([x, 0, NEAR], [x + s, 11, door], concrete);
    b.span([x + s * 0.4, 11, NEAR], [x + s, 38, door], concrete);
    for (const y of [13, 17.5, 22, 26.5, 31])
      b.span([x - s * 0.1, y, NEAR], [x + s * 0.5, y + 0.35, door]);
    for (const [y, radius] of [
      [13.6, 0.55],
      [15.1, 0.38],
      [16, 0.24],
    ] as const)
      b.pipe([x - s * 1.4, y, NEAR], [x - s * 1.4, y, door], radius, machine, 10);
    const slope = Math.hypot(walls, 5);
    const across: Vec3 = [(s * walls) / slope, -5 / slope, 0];
    b.block(
      [centre + (s * walls) / 2, 36.6, -89],
      [across, [-across[1], across[0], 0], [0, 0, 1]],
      [slope / 2, 0.2, 104],
      concrete,
    );
  }
  const left = centre - doorWidth / 2;
  const right = centre + doorWidth / 2;
  b.span([centre - walls, 0, door], [left, 40, door - 2], concrete);
  b.span([right, 0, door], [centre + walls, 40, door - 2], concrete);
  b.span([left, doorHeight, door], [right, 40, door - 2], concrete);
  b.span([left - 1.4, 0, door + 0.8], [left, doorHeight + 1.4, door]);
  b.span([right, 0, door + 0.8], [right + 1.4, doorHeight + 1.4, door]);
  b.span([left - 6, doorHeight, door + 1.4], [right + 6, doorHeight + 1.8, door]);
}

function handrail(b: MeshBuilder, x: number, y: number): void {
  const middle = (NEAR + door + 2) / 2;
  const length = NEAR - door - 2;
  b.box(x, y + 1.1, middle, 0.07, 0.07, length).box(x, y + 0.55, middle, 0.05, 0.05, length);
  for (let z = NEAR; z >= door + 2; z -= 2) b.box(x, y + 0.55, z, 0.06, 1.1, 0.06);
}

function ladder(b: MeshBuilder, x: number, z: number, bottom: number, top: number): void {
  for (const s of SIDES) b.box(x + s * 0.27, (bottom + top) / 2, z, 0.06, top - bottom, 0.06);
  for (let y = bottom + 0.3; y < top; y += 0.3) b.box(x, y, z, 0.54, 0.035, 0.035);
}

/** Columns, crane girders, roof trusses, and the walkways: a handrail is the size of a person. */
function frame(b: MeshBuilder): void {
  for (const z of BAYS) {
    for (const s of SIDES) {
      const x = centre + s * columns;
      b.box(x, 0.6, z, 2.8, 1.2, 3, MATERIAL.concrete);
      lacedColumn(b, [x, 1.2, z], 26, 1.7, 2.1);
      b.span([x - 0.5, 26, z - 0.9], [x + 0.5, 34, z + 0.9]);
      b.box(x - s * 0.9, 25.4, z, 2.6, 1.1, 1.5);
      b.bar([x + s * 0.6, 22, z], [x + s * (walls - columns), 27, z], 0.4, 0.4);
      if (Math.abs(z) % 48 === 8) ladder(b, x - s * 1.15, z + 1.3, 1, 26);
    }
    truss(b, z);
  }
  for (const s of SIDES) {
    const girder = centre + s * (columns - 1.4);
    b.span([girder - 0.55, 26, NEAR], [girder + 0.55, 28.2, door + 2]);
    b.box(girder, 28.3, -89, 0.2, 0.2, 206);
    b.span([girder - 0.9, 26, NEAR], [girder + 0.9, 26.16, door + 2]);
    b.span([girder - 0.9, 28.05, NEAR], [girder + 0.9, 28.2, door + 2]);
    const walkway = centre + s * (columns + 1.6);
    b.span([walkway - 1.1, 9.8, NEAR], [walkway + 1.1, 10, door + 2]);
    handrail(b, walkway - s * 1.1, 10);
    for (const z of BAYS) b.bar([walkway + s * 2.6, 7.8, z], [walkway - s, 9.8, z], 0.2, 0.2);
  }
  for (const k of [-3, -2, -1, 1, 2, 3])
    b.box(centre + k * 6.4, 37.6 - Math.abs(k) * 1.12, -89, 0.28, 0.4, 206);
}

function truss(b: MeshBuilder, z: number): void {
  const left = centre - columns;
  const panels = 10;
  const width = (columns * 2) / panels;
  const chord = (x: number) => 33.4 + 3.9 * (1 - Math.abs(x - centre) / columns);
  b.box(centre, 31, z, columns * 2, 0.5, 0.55);
  for (const s of SIDES)
    b.bar([centre, chord(centre), z], [centre + s * columns, chord(left), z], 0.45, 0.45);
  for (let k = 0; k <= panels; k++) {
    const x = left + k * width;
    b.span([x - 0.12, 31, z - 0.12], [x + 0.12, chord(x), z + 0.12]);
    if (k === panels) break;
    const rising = k < panels / 2;
    b.bar(
      [x, rising ? 31 : chord(x), z],
      [x + width, rising ? chord(x + width) : 31, z],
      0.17,
      0.17,
    );
  }
}

function floorTracks(b: MeshBuilder): void {
  for (const x of tracks)
    for (const s of SIDES) b.box(x + s * 1.9, 0.07, -92, 0.16, 0.14, 200, MATERIAL.pale);
  for (const s of SIDES) b.box(centre + s * 17.6, 0.12, -89, 0.5, 0.24, 206, MATERIAL.concrete);
}

/** What hangs and lies about: travelling cranes, cables, a stair, the foreman's cabin. */
function dressing(b: MeshBuilder): void {
  const { machine, cable, steel, glass, concrete } = MATERIAL;
  for (const [z, x] of [
    [-38, 12],
    [-108, -6],
    [-142, 9],
  ] as const) {
    for (const s of SIDES) b.box(centre, 29.6, z + s * 1.6, 41, 2, 0.7, machine);
    b.box(x, 31.2, z, 4, 1.6, 4.6, machine);
    for (const s of SIDES) b.box(x + s * 0.35, 24.6, z, 0.07, 12, 0.07, cable);
    b.box(x, 18, z, 1.3, 1.5, 0.9, machine).pipe([x, 17.4, z], [x, 16, z], 0.16, steel, 8);
    b.bar([x, 16, z], [x + 0.8, 15.4, z], 0.3, 0.3);
    b.bar([x + 0.8, 15.4, z], [x + 0.6, 14.9, z], 0.26, 0.26);
  }
  for (const [x, z, y] of [
    [-13, -24, 13],
    [-10.5, -47, 18],
    [21, -40, 14],
    [19, -74, 11],
    [-12, -76, 15],
    [22, -106, 13],
    [-14, -112, 12],
    [-9, -28, 20],
    [23.5, -56, 17],
    [9, -46, 21],
  ] as const) {
    b.span([x - 0.045, y, z - 0.045], [x + 0.045, 32, z + 0.045], cable);
    b.box(x, y - 0.3, z, 0.3, 0.6, 0.3);
  }
  const stair = centre + columns - 2.6;
  for (let k = 0; k < 44; k++) b.box(stair, 0.23 * (k + 1), -46 - k * 0.27, 1.6, 0.05, 0.28);
  for (const s of SIDES) {
    const x = stair + s * 0.85;
    b.bar([x, 0.1, -46], [x, 10.1, -58], 0.08, 0.3).bar([x, 1.2, -46], [x, 11.2, -58], 0.06, 0.06);
    for (let k = 0; k < 9; k++) b.box(x, 0.65 + k * 1.16, -46.3 - k * 1.4, 0.05, 1.1, 0.05);
  }
  b.span([stair - 0.9, 9.8, -58], [centre + columns + 1, 10, -60.5]);
  const cabin = centre + columns;
  b.span([cabin - 2.8, 10, -78], [cabin + 4, 10.3, -68]);
  b.span([cabin - 2.8, 13.7, -78.4], [cabin + 4, 14, -67.6]);
  b.span([cabin - 2.6, 10.3, -78], [cabin - 2.4, 11.2, -68]);
  b.span([cabin - 2.6, 13, -78], [cabin - 2.4, 13.7, -68]);
  for (const z of [-78, -75.5, -73, -70.5, -68]) b.box(cabin - 2.5, 12, z, 0.24, 3.6, 0.24);
  b.quad([cabin - 2.45, 12.1, -73], [0, 0, 1], [0, 1, 0], 5, 0.9, glass);
  b.span([cabin - 2.6, 10.3, -68.2], [cabin + 4, 13.7, -68], concrete);
}
