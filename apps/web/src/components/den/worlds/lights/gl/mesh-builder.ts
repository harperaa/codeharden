import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from "three";
import type { Vec3 } from "../scene/math";

/** What a surface is made of. Written per vertex; `shaders/surface.ts` turns it into metal. */
export const MATERIAL = {
  steel: 0,
  machine: 1,
  concrete: 2,
  floor: 3,
  pale: 5,
  piece: 6,
  carrier: 7,
  glass: 8,
  cable: 9,
} as const;
export type Material = (typeof MATERIAL)[keyof typeof MATERIAL];

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v: Vec3): Vec3 => {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
};
const along = (from: Vec3, axis: Vec3, metres: number): Vec3 => [
  from[0] + axis[0] * metres,
  from[1] + axis[1] * metres,
  from[2] + axis[2] * metres,
];
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;

/** Axes for something long: z along it, y as upright as it can be. */
function axesAlong(from: Vec3, to: Vec3) {
  const span: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const z = unit(span);
  const x = unit(cross(Math.abs(z[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0], z));
  return { x, y: cross(z, x), z, length: Math.hypot(...span) };
}

/**
 * Merges thousands of boxes and pipes into one draw call. Every face also carries where on it a
 * point lies and how big it is, in metres, so the shader can round its edges and lay out seams.
 */
export class MeshBuilder {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly tangents: number[] = [];
  readonly faces: number[] = [];
  readonly materials: number[] = [];
  readonly indices: number[] = [];

  quad(centre: Vec3, u: Vec3, v: Vec3, halfU: number, halfV: number, material: Material): this {
    const first = this.positions.length / 3;
    const normal = cross(u, v);
    for (const [a, b] of CORNERS) {
      this.positions.push(...along(along(centre, u, halfU * a), v, halfV * b));
      this.normals.push(...normal);
      this.tangents.push(...u);
      this.faces.push(halfU * a, halfV * b, halfU, halfV);
      this.materials.push(material);
    }
    this.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    return this;
  }

  /** A box around `centre` on its own axes, by half sizes. */
  block(centre: Vec3, axes: [Vec3, Vec3, Vec3], half: Vec3, material: Material): this {
    const [x, y, z] = axes;
    const [hx, hy, hz] = half;
    this.quad(along(centre, x, hx), y, z, hy, hz, material);
    this.quad(along(centre, x, -hx), z, y, hz, hy, material);
    this.quad(along(centre, y, hy), z, x, hz, hx, material);
    this.quad(along(centre, y, -hy), x, z, hx, hz, material);
    this.quad(along(centre, z, hz), x, y, hx, hy, material);
    return this.quad(along(centre, z, -hz), y, x, hy, hx, material);
  }

  /** An upright box: its centre and full sizes. */
  box(
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    material: Material = MATERIAL.steel,
  ): this {
    const axes: [Vec3, Vec3, Vec3] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    return this.block([x, y, z], axes, [width / 2, height / 2, depth / 2], material);
  }

  /** An upright box between two corners. */
  span(from: Vec3, to: Vec3, material: Material = MATERIAL.steel): this {
    return this.box(
      (from[0] + to[0]) / 2,
      (from[1] + to[1]) / 2,
      (from[2] + to[2]) / 2,
      Math.abs(to[0] - from[0]),
      Math.abs(to[1] - from[1]),
      Math.abs(to[2] - from[2]),
      material,
    );
  }

  /** A bar from one point to another. */
  bar(
    from: Vec3,
    to: Vec3,
    width: number,
    height: number,
    material: Material = MATERIAL.steel,
  ): this {
    const { x, y, z, length } = axesAlong(from, to);
    const centre: Vec3 = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2];
    return this.block(centre, [x, y, z], [width / 2, height / 2, length / 2], material);
  }

  /** A round pipe; with another `endRadius`, a cone. */
  pipe(
    from: Vec3,
    to: Vec3,
    radius: number,
    material: Material = MATERIAL.steel,
    sides = 12,
    endRadius = radius,
  ): this {
    const { x, y, z, length } = axesAlong(from, to);
    const first = this.positions.length / 3;
    for (let k = 0; k <= sides; k++) {
      const angle = (k / sides) * Math.PI * 2;
      const normal = along(along([0, 0, 0], x, Math.cos(angle)), y, Math.sin(angle));
      for (const end of [0, 1]) {
        this.positions.push(...along(end ? to : from, normal, end ? endRadius : radius));
        this.normals.push(...normal);
        this.tangents.push(...z);
        // A huge face height keeps the shader from rounding an edge that isn't there.
        this.faces.push((end - 0.5) * length, 0, length / 2, 99);
        this.materials.push(material);
      }
      if (k === sides) break;
      const a = first + k * 2;
      this.indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
    return this;
  }

  geometry(): BufferGeometry {
    const geometry = new BufferGeometry();
    const attribute = (values: number[], size: number) =>
      new BufferAttribute(new Float32Array(values), size);
    geometry.setAttribute("position", attribute(this.positions, 3));
    geometry.setAttribute("aNormal", attribute(this.normals, 3));
    geometry.setAttribute("aTangent", attribute(this.tangents, 3));
    geometry.setAttribute("aFace", attribute(this.faces, 4));
    geometry.setAttribute("aMaterial", attribute(this.materials, 1));
    geometry.setIndex(new BufferAttribute(new Uint32Array(this.indices), 1));
    geometry.boundingSphere = new Sphere(new Vector3(), 1e4);
    return geometry;
  }
}
