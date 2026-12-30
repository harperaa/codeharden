import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from "three";

/** Points along each side: fine enough for the edge the block grows by. */
const ACROSS = 60;
const UP = 20;
const ALONG = 30;

const spaced = (count: number) => Array.from({ length: count + 1 }, (_, i) => (i / count) * 2 - 1);

/** A cube from -1 to 1 with a grid on every side: `shaders/growth.ts` gives it its shape. */
export function blockGeometry(): BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const grid = (us: number[], vs: number[], place: (u: number, v: number) => number[]) => {
    const first = positions.length / 3;
    for (const v of vs) for (const u of us) positions.push(...place(u, v));
    for (let j = 0; j < vs.length - 1; j++)
      for (let i = 0; i < us.length - 1; i++) {
        const a = first + j * us.length + i;
        const b = a + us.length;
        indices.push(a, a + 1, b + 1, a, b + 1, b);
      }
  };
  const [x, y, z] = [spaced(ACROSS), spaced(UP), spaced(ALONG)];
  for (const side of [-1, 1]) {
    grid(x, y, (u, v) => [u, v, side]);
    grid(z, y, (u, v) => [side, v, u]);
    grid(x, z, (u, v) => [u, side, v]);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setIndex(indices);
  geometry.boundingSphere = new Sphere(new Vector3(), 1e4);
  return geometry;
}
