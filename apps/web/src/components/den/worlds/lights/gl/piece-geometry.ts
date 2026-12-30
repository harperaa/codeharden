import {
  BufferAttribute,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  ShapeUtils,
  Sphere,
  Vector2,
  Vector3,
} from "three";
import { PIECE } from "../scene/plan";
import { inset, markOutlines, onRawBlock, type Point } from "./mark-outline";
import { MATERIAL, MeshBuilder } from "./mesh-builder";

/** How deep the chamfer is, and half the thickness of the finished mark and of the raw block. */
const CHAMFER = 0.16;
const HALF_DEPTH = PIECE.depth / 2;
const RAW_HALF_DEPTH = PIECE.rawDepth / 2;
const MIDDLE = PIECE.base + PIECE.height / 2;

/** Every point twice: `position` on the finished mark, `raw` on the block it starts as. */
class PieceMesh {
  readonly positions: number[] = [];
  readonly raw: number[] = [];
  readonly materials: number[] = [];
  readonly indices: number[] = [];

  point(finished: Point, raw: Point, z: number, rawZ: number): number {
    this.positions.push(finished[0], finished[1] + MIDDLE, z);
    this.raw.push(raw[0], raw[1] + MIDDLE, rawZ);
    this.materials.push(MATERIAL.piece);
    return this.positions.length / 3 - 1;
  }

  quad(a: number, b: number, c: number, d: number, flip = false): void {
    if (flip) this.indices.push(a, c, b, a, d, c);
    else this.indices.push(a, b, c, a, c, d);
  }
}

/** Front, back, chamfers and sides of one half of the mark. */
function addHalf(mesh: PieceMesh, shape: Point[], hole: Point[] | null): void {
  const rings = [
    { outer: shape, inner: inset(shape, CHAMFER), raw: shape.map((p) => onRawBlock(p, "shape")) },
    ...(hole
      ? [
          {
            outer: hole,
            inner: inset(hole, CHAMFER * 0.8),
            raw: hole.map((p) => onRawBlock(p, "hole")),
          },
        ]
      : []),
  ];
  const flat = (points: Point[]) => points.map(([x, y]) => new Vector2(x, y));
  const [outside, ...holes] = rings.map((ring) => flat(ring.inner));
  const triangles = ShapeUtils.triangulateShape(outside ?? [], holes);
  const edge = HALF_DEPTH - CHAMFER;
  const rawEdge = RAW_HALF_DEPTH - 0.02;
  for (const face of [1, -1]) {
    const first = mesh.positions.length / 3;
    for (const ring of rings)
      ring.inner.forEach((point, i) => {
        mesh.point(point, ring.raw[i] ?? [0, 0], face * HALF_DEPTH, face * RAW_HALF_DEPTH);
      });
    for (const [a = 0, b = 0, c = 0] of triangles) {
      if (face > 0) mesh.indices.push(first + a, first + b, first + c);
      else mesh.indices.push(first + a, first + c, first + b);
    }
    eachEdge(rings, (ring, i, next) => {
      const { outer, inner, raw } = ring;
      const at = (from: Point[], k: number, z: number, rawZ: number) =>
        mesh.point(from[k] ?? [0, 0], raw[k] ?? [0, 0], face * z, face * rawZ);
      mesh.quad(
        at(outer, i, edge, rawEdge),
        at(outer, next, edge, rawEdge),
        at(inner, next, HALF_DEPTH, RAW_HALF_DEPTH),
        at(inner, i, HALF_DEPTH, RAW_HALF_DEPTH),
        face < 0,
      );
    });
  }
  eachEdge(rings, ({ outer, raw }, i, next) => {
    const at = (k: number, side: number) =>
      mesh.point(outer[k] ?? [0, 0], raw[k] ?? [0, 0], side * edge, side * rawEdge);
    mesh.quad(at(i, 1), at(i, -1), at(next, -1), at(next, 1));
  });
}

function eachEdge<Ring extends { outer: Point[] }>(
  rings: Ring[],
  visit: (ring: Ring, i: number, next: number) => void,
): void {
  for (const ring of rings)
    for (let i = 0; i < ring.outer.length; i++) visit(ring, i, (i + 1) % ring.outer.length);
}

/** The low flat car a piece rides on, with its cradle. */
function carrier(): MeshBuilder {
  const b = new MeshBuilder();
  const { carrier: dark } = MATERIAL;
  b.box(0, 0.72, 0, 6.2, 0.5, 3.4, dark).box(0, 1.05, 0, 3.6, 0.36, 2.6, dark);
  for (const x of [-1.9, 1.9])
    for (const z of [-1.1, 1.1]) b.pipe([x - 0.16, 0.42, z], [x + 0.16, 0.42, z], 0.42, dark, 14);
  for (const s of [-1, 1]) b.bar([s * 1.6, 1.1, 0], [s * 2.9, 2.6, 0], 1.3, 0.34, dark);
  return b;
}

/**
 * Every piece of work in one instanced draw. `aPlace` is where each stands and its turn, `aForm`
 * how far its outside and inside are cut, its heat and its seed.
 */
export function pieceGeometry(max: number): InstancedBufferGeometry {
  const mesh = new PieceMesh();
  for (const { shape, hole } of markOutlines()) addHalf(mesh, shape, hole);
  const car = carrier();
  const first = mesh.positions.length / 3;
  mesh.positions.push(...car.positions);
  mesh.raw.push(...car.positions);
  mesh.materials.push(...car.materials);
  mesh.indices.push(...car.indices.map((i) => first + i));

  const geometry = new InstancedBufferGeometry();
  const attribute = (values: number[], size: number) =>
    new BufferAttribute(new Float32Array(values), size);
  geometry.setAttribute("position", attribute(mesh.positions, 3));
  geometry.setAttribute("aRaw", attribute(mesh.raw, 3));
  geometry.setAttribute("aMaterial", attribute(mesh.materials, 1));
  geometry.setIndex(mesh.indices);
  for (const name of ["aPlace", "aForm"]) {
    const each = new InstancedBufferAttribute(new Float32Array(max * 4), 4);
    each.setUsage(DynamicDrawUsage);
    geometry.setAttribute(name, each);
  }
  geometry.instanceCount = 0;
  geometry.boundingSphere = new Sphere(new Vector3(), 1e4);
  return geometry;
}
