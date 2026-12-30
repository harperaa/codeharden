import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
} from "three";
import { srgbToHex } from "@/lib/oklch";
import type { WorkshopLayout } from "../scene/layout";
import { softBox } from "./floor-paint";
import { canvasOf, type Kit } from "./kit";
import type { FloorPalette } from "./palette";

/**
 * What the building stands on (#476): a low plinth with rounded corners and a loading apron in
 * front of the dock door, and under it a pool of light on the ground that fades into the page's
 * backdrop, so the factory sits somewhere instead of floating. The building's own shadow on the
 * plinth and the plinth's on the ground are painted into two small textures.
 */

/** How far the plinth reaches past the building: left, right (the apron), back and front. */
export const APRON = { left: 0.55, right: 1.3, back: 0.5, front: 0.8 } as const;
/** The plinth's top, just under the building's base, and its thickness. */
export const PLINTH_Y = -0.3;
const PLINTH_H = 0.3;
const BEVEL = 0.05;
/** The pool of light reaches this far past the plinth. */
const POOL = 3.6;

export function buildGrounds(layout: WorkshopLayout, p: FloorPalette, kit: Kit): Group {
  const group = new Group();
  const { bounds } = layout;
  const x0 = bounds.x0 - APRON.left;
  const x1 = bounds.x1 + APRON.right;
  const z0 = bounds.z0 - APRON.back;
  const z1 = bounds.z1 + APRON.front;
  const w = x1 - x0;
  const d = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;

  const paint = kit.canvasTexture(apronCanvas(layout, x0, z0, w, d, p));
  const slab = new Mesh(kit.own(slabGeometry(w, d, 0.55)), [
    kit.matte(null, { map: paint }),
    kit.matte(p.plinth),
  ]);
  slab.position.set(cx, PLINTH_Y - PLINTH_H, cz);
  group.add(slab);

  const pool = new Mesh(
    kit.own(new PlaneGeometry(w + 2 * POOL, d + 2 * POOL)),
    kit.own(
      new MeshBasicMaterial({
        map: kit.canvasTexture(poolCanvas(w, d, p)),
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    ),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.set(cx, PLINTH_Y - PLINTH_H - 0.02, cz);
  group.add(pool);
  return group;
}

/**
 * A slab with rounded corners and a softened top edge, its base centred on the origin. Its top is
 * the first material group, with the paint laid over it from the back left; its sides the second.
 */
function slabGeometry(w: number, d: number, r: number): BufferGeometry {
  // Once round the outline: each point, and the way out from there.
  const outline: { x: number; z: number; nx: number; nz: number }[] = [];
  const steps = 8;
  for (const [corner, sx, sz] of [
    [0, 1, 1],
    [1, -1, 1],
    [2, -1, -1],
    [3, 1, -1],
  ] as const)
    for (let i = 0; i <= steps; i++) {
      const angle = (corner + i / steps) * (Math.PI / 2);
      const nx = Math.cos(angle);
      const nz = Math.sin(angle);
      outline.push({ x: sx * (w / 2 - r) + r * nx, z: sz * (d / 2 - r) + r * nz, nx, nz });
    }
  const n = outline.length;
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const vertex = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    position.push(x, y, z);
    normal.push(nx, ny, nz);
    uv.push(x / w + 0.5, 0.5 - z / d);
  };

  // The top: a fan round its middle.
  vertex(0, PLINTH_H, 0, 0, 1, 0);
  for (const p of outline) vertex(p.x - BEVEL * p.nx, PLINTH_H, p.z - BEVEL * p.nz, 0, 1, 0);
  for (let i = 0; i < n; i++) index.push(0, 1 + ((i + 1) % n), 1 + i);
  const top = index.length;

  // The sides: rings from the ground up and over the edge; `turn` goes from out (0) to up (90°).
  const rings = [[0, 0], ...[0, 1, 2, 3].map((k) => [1, (k * Math.PI) / 6])] as [number, number][];
  const first = position.length / 3;
  for (const [up, turn] of rings)
    for (const p of outline) {
      const out = Math.cos(turn);
      const rise = Math.sin(turn);
      const inset = BEVEL * (1 - out);
      const y = up * (PLINTH_H - BEVEL + BEVEL * rise);
      vertex(p.x - inset * p.nx, y, p.z - inset * p.nz, p.nx * out, rise, p.nz * out);
    }
  for (let k = 0; k + 1 < rings.length; k++)
    for (let i = 0; i < n; i++) {
      const a = first + k * n + i;
      const b = first + k * n + ((i + 1) % n);
      index.push(a, a + n, b, b, a + n, b + n);
    }

  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(position, 3));
  g.setAttribute("normal", new Float32BufferAttribute(normal, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.addGroup(0, top, 0);
  g.addGroup(top, index.length - top, 1);
  return g;
}

/** The light on the ground, brightest around the plinth, with the plinth's shadow in it. */
function poolCanvas(w: number, d: number, p: FloorPalette): HTMLCanvasElement {
  const s = 14;
  const W = (w + 2 * POOL) * s;
  const H = (d + 2 * POOL) * s;
  const canvas = canvasOf(W, H);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  // Several wide soft boxes over one another fall off like light does.
  const light = p.dark ? "rgba(122, 134, 160, 0.16)" : "rgba(255, 255, 255, 0.4)";
  for (const grow of [0.2, 0.8, 1.5])
    softBox(
      ctx,
      (POOL - grow) * s,
      (POOL - grow) * s,
      (w + 2 * grow) * s,
      (d + 2 * grow) * s,
      s * 3,
      light,
    );
  const dark = p.dark ? "rgba(3, 5, 10, 0.75)" : "rgba(40, 52, 78, 0.3)";
  softBox(ctx, (POOL + 0.1) * s, (POOL + 0.1) * s, w * s, d * s, s * 1.5, dark);
  softBox(ctx, (POOL + 0.05) * s, (POOL + 0.05) * s, w * s, d * s, s * 0.4, dark);
  return canvas;
}

/** What is painted on the plinth: the building's shadow, a border, and the dock's apron. */
function apronCanvas(
  layout: WorkshopLayout,
  x0: number,
  z0: number,
  w: number,
  d: number,
  p: FloorPalette,
): HTMLCanvasElement {
  const s = 48;
  const canvas = canvasOf(w * s, d * s);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = srgbToHex(p.plinth);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const { bounds, shipDoor } = layout;
  const px = (x: number) => (x - x0) * s;
  const pz = (z: number) => (z - z0) * s;
  const line = srgbToHex(p.line);

  // A thin line inset from the edge.
  ctx.strokeStyle = line;
  ctx.globalAlpha = p.dark ? 0.22 : 0.4;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(s * 0.24, s * 0.24, w * s - s * 0.48, d * s - s * 0.48, s * 0.36);
  ctx.stroke();

  // The apron at the dock: a marked bay for whatever comes to collect.
  const left = px(bounds.x1 + 0.4);
  const right = px(bounds.x1 + APRON.right - 0.36);
  const top = pz(shipDoor.z - 0.72);
  const bottom = pz(shipDoor.z + 0.72);
  ctx.globalAlpha = p.dark ? 0.55 : 0.7;
  ctx.lineWidth = s * 0.05;
  ctx.beginPath();
  ctx.moveTo(right, top);
  ctx.lineTo(left, top);
  ctx.moveTo(right, bottom);
  ctx.lineTo(left, bottom);
  ctx.stroke();
  ctx.globalAlpha = p.dark ? 0.3 : 0.45;
  ctx.lineWidth = s * 0.07;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const at of [0.38, 0.68]) {
    const x = left + (right - left) * at;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.07, pz(shipDoor.z) - s * 0.16);
    ctx.lineTo(x + s * 0.07, pz(shipDoor.z));
    ctx.lineTo(x - s * 0.07, pz(shipDoor.z) + s * 0.16);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // The building's contact shadow, over the paint.
  const dark = p.dark ? 0.62 : 0.34;
  const bw = (bounds.x1 - bounds.x0 + 0.35) * s;
  const bd = (bounds.z1 - bounds.z0 + 0.35) * s;
  const bx = px(bounds.x0 - 0.17);
  const bz = pz(bounds.z0 - 0.17);
  softBox(ctx, bx + s * 0.12, bz, bw, bd, s * 0.8, `rgba(4, 6, 12, ${dark * 0.7})`);
  softBox(ctx, bx, bz, bw, bd, s * 0.22, `rgba(4, 6, 12, ${dark})`);
  return canvas;
}
