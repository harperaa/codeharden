import { type BufferGeometry, CylinderGeometry, Quaternion, Vector3 } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** Small helpers for building geometries out of primitives (no model files). */

/** Moves a fresh geometry into place and returns it. */
export function placed(
  g: BufferGeometry,
  x: number,
  y: number,
  z: number,
  rot?: [number, number, number],
  scale?: [number, number, number],
) {
  if (scale) g.scale(...scale);
  if (rot) {
    g.rotateX(rot[0]);
    g.rotateY(rot[1]);
    g.rotateZ(rot[2]);
  }
  g.translate(x, y, z);
  return g;
}

/** A thin rod from one point to another. */
export function rod(from: [number, number, number], to: [number, number, number], r: number) {
  const a = new Vector3(...from);
  const b = new Vector3(...to);
  const dir = b.clone().sub(a);
  const g = new CylinderGeometry(r, r, dir.length(), 6);
  g.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir.normalize()));
  const mid = a.add(b).multiplyScalar(0.5);
  return g.translate(mid.x, mid.y, mid.z);
}

export function merged(parts: BufferGeometry[]): BufferGeometry {
  // Some primitives come without an index (or without uvs); give every part both so they merge.
  const indexed = parts.map((g) => {
    if (!g.index) {
      const count = g.getAttribute("position").count;
      g.setIndex(Array.from({ length: count }, (_, i) => i));
    }
    return g;
  });
  const out = mergeGeometries(indexed) as BufferGeometry;
  for (const g of indexed) g.dispose();
  return out;
}
