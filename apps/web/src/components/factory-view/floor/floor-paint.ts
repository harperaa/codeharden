import { type Rgb, srgbToHex } from "@/lib/oklch";
import {
  BOOTH,
  type Box,
  DESK,
  type Point,
  SEAT_PITCH,
  WALKWAY,
  type WorkshopLayout,
} from "../scene/layout";
import { type LookoutLayout, POD, TABLE } from "../scene/lookout";
import { canvasOf } from "./kit";
import type { FloorPalette } from "./palette";
import { FONT } from "./textures";

/**
 * The Workshop's floor in one texture (#420): poured concrete with a coated pad per station, the
 * front walkway with the stations' names, the repair bay's hazard border and the marked way from
 * the merge belt to the dock. Everything that stands on the floor for good has its soft contact
 * shadow painted in here, once, so the room has depth at no cost per frame.
 */

const hex = srgbToHex;

/** Pixels per world unit on the floor, smaller for very long halls so the canvas stays modest. */
function floorScale(layout: WorkshopLayout): number {
  const { x0, x1 } = layout.bounds;
  return Math.max(24, Math.min(96, Math.floor(4096 / (x1 - x0))));
}

/** A cheap repeatable noise, so the concrete looks the same on every paint. */
function speckle(i: number): number {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

const rgba = ([r, g, b]: Rgb, a: number) =>
  `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`;

/** Draws a box's blurred shadow only: the box itself lands far outside the canvas. */
export function softBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  blur: number,
  colour: string,
): void {
  const away = 20_000;
  ctx.save();
  ctx.shadowColor = colour;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = away;
  ctx.fillStyle = "#000";
  ctx.fillRect(x - away, y, w, h);
  ctx.restore();
}

export function floorCanvas(layout: WorkshopLayout, p: FloorPalette): HTMLCanvasElement {
  const { x0, x1, z0, z1 } = layout.bounds;
  const s = floorScale(layout);
  const canvas = canvasOf((x1 - x0) * s, (z1 - z0) * s);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const px = (x: number) => (x - x0) * s;
  const pz = (z: number) => (z - z0) * s;
  const W = canvas.width;
  const H = canvas.height;
  const front = z1 - WALKWAY;

  concrete(ctx, W, H, s, p);

  // Each station's pad: a coat a shade lighter than the concrete, with a thin painted edge.
  const pad = (x: number, z: number, w: number, d: number, fill: number) => {
    ctx.beginPath();
    ctx.roundRect(px(x), pz(z), w * s, d * s, s * 0.14);
    ctx.fillStyle = p.dark ? `rgba(222, 232, 250, ${fill})` : `rgba(255, 255, 255, ${fill * 4})`;
    ctx.fill();
    ctx.lineWidth = Math.max(1, s * 0.022);
    ctx.strokeStyle = rgba(p.line, p.dark ? 0.5 : 0.6);
    ctx.stroke();
  };
  for (const zone of layout.zones)
    if (zone.id !== "intake")
      pad(zone.x0 - 0.12, z0 + 0.16, zone.x1 - zone.x0 + 0.24, front - z0 - 0.3, 0.04);

  // The walkway along the front, between two lines.
  ctx.fillStyle = p.dark ? "rgba(8, 10, 16, 0.2)" : "rgba(60, 72, 96, 0.07)";
  const walkX = px(layout.bay.x1 + 0.22);
  ctx.fillRect(walkX, pz(front) + s * 0.04, W - walkX, H);
  ctx.fillStyle = rgba(p.line, 0.75);
  const line = Math.max(2, s * 0.035);
  ctx.fillRect(walkX, pz(front) + s * 0.04, W - walkX - s * 0.12, line);

  zoneNames(ctx, layout, p, s, px, pz);
  shipLane(ctx, layout, p, s, px, pz);
  repairBay(ctx, layout, p, s, px, pz);

  // Where the shipping crew stands: painted corners.
  ctx.strokeStyle = rgba(p.line, 0.85);
  ctx.lineWidth = Math.max(1.5, s * 0.026);
  for (const seat of layout.seats.ship)
    corners(ctx, px(seat.stand.x), pz(seat.stand.z), 0.33 * s, 0.13 * s);

  edgeShade(ctx, s, W, H, p);
  contactShadows(ctx, layout, p, s, px, pz);
  return canvas;
}

/** The Lookout's floor: the same concrete, a pad under the pods and one under the map table. */
export function lookoutFloorCanvas(l: LookoutLayout, p: FloorPalette): HTMLCanvasElement {
  const { x0, x1, z0, z1 } = l.bounds;
  const s = 80;
  const canvas = canvasOf((x1 - x0) * s, (z1 - z0) * s);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const px = (x: number) => (x - x0) * s;
  const pz = (z: number) => (z - z0) * s;
  const W = canvas.width;
  const H = canvas.height;
  concrete(ctx, W, H, s, p);
  const first = l.pods[0]?.console;
  const last = l.pods[l.pods.length - 1]?.console;
  ctx.strokeStyle = rgba(p.line, p.dark ? 0.5 : 0.6);
  ctx.lineWidth = s * 0.022;
  ctx.fillStyle = p.dark ? "rgba(222, 232, 250, 0.04)" : "rgba(255, 255, 255, 0.16)";
  const pads: [number, number, number, number][] = [[l.table.x - 1.35, l.table.z - 0.78, 2.7, 1.3]];
  if (first && last)
    pads.push([first.x - POD.w / 2 - 0.14, z0 + 0.14, last.x - first.x + POD.w + 0.28, 1.1]);
  for (const [x, z, w, d] of pads) {
    ctx.beginPath();
    ctx.roundRect(px(x), pz(z), w * s, d * s, s * 0.14);
    ctx.fill();
    ctx.stroke();
  }
  edgeShade(ctx, s, W, H, p);
  for (const pod of l.pods) underShade(ctx, pod.console, POD.w, POD.d, 0.8, s, px, pz, p);
  underShade(ctx, l.table, TABLE.w, TABLE.d, 0.55, s, px, pz, p);
  return canvas;
}

/** Concrete: slow drifts of tone, fine speckle, wide joints. */
function concrete(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  s: number,
  p: FloorPalette,
): void {
  ctx.fillStyle = hex(p.floor);
  ctx.fillRect(0, 0, W, H);
  const drift = p.dark ? 0.05 : 0.035;
  for (let i = 0; i < W / (s * 0.8); i++) {
    const x = speckle(i * 5 + 2) * W;
    const y = speckle(i * 9 + 4) * H;
    const r = s * (0.8 + speckle(i * 3 + 8) * 1.8);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const tone = speckle(i * 11 + 1) > 0.5 ? "255,255,255" : "0,0,0";
    g.addColorStop(0, `rgba(${tone},${drift})`);
    g.addColorStop(1, `rgba(${tone},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  for (let i = 0; i < W * H * 0.0012; i++) {
    ctx.fillStyle = speckle(i * 3) > 0.5 ? "rgba(255,255,255,0.045)" : "rgba(0,0,0,0.06)";
    const size = 1 + speckle(i * 13) * 1.4;
    ctx.fillRect(speckle(i) * W, speckle(i * 7 + 1) * H, size, size);
  }
  // Joints every two units, each a dark cut with a lit edge.
  for (const [off, tone] of [
    [0, p.dark ? "rgba(0,0,0,0.3)" : "rgba(40,50,70,0.13)"],
    [1.5, "rgba(255,255,255,0.05)"],
  ] as const) {
    ctx.fillStyle = tone;
    for (let x = 2 * s; x < W; x += 2 * s) ctx.fillRect(x + off, 0, 1.5, H);
    for (let y = 2 * s; y < H; y += 2 * s) ctx.fillRect(0, y + off, W, 1.5);
  }
}

type Place = (v: number) => number;

/** The stations' names in the walkway, with the way the work flows between them. */
function zoneNames(
  ctx: CanvasRenderingContext2D,
  layout: WorkshopLayout,
  p: FloorPalette,
  s: number,
  px: Place,
  pz: Place,
): void {
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const y = pz(layout.bounds.z1 - WALKWAY / 2) + s * 0.05;
  const size = s * 0.36;
  ctx.font = `700 ${size}px ${FONT}`;
  ctx.letterSpacing = `${size * 0.14}px`;
  for (const zone of layout.zones) {
    // Intake has the repair bay in front of it; its sign on the wall names it.
    if (zone.id === "intake") continue;
    ctx.fillStyle = p.paint;
    ctx.fillText(zone.label, px((zone.x0 + zone.x1) / 2) + size * 0.07, y);
    if (zone.id === "ship") continue;
    // Two chevrons toward the next station.
    const x = px(zone.x1 + WALKWAY / 2);
    ctx.strokeStyle = rgba(p.line, 0.8);
    ctx.lineWidth = s * 0.045;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const dx of [-0.08, 0.06]) {
      ctx.beginPath();
      ctx.moveTo(x + (dx - 0.05) * s, y - s * 0.1);
      ctx.lineTo(x + (dx + 0.05) * s, y);
      ctx.lineTo(x + (dx - 0.05) * s, y + s * 0.1);
      ctx.stroke();
    }
  }
  ctx.letterSpacing = "0px";
}

/** The marked way a merged crate takes: from the end of the merge belt to the dock door. */
function shipLane(
  ctx: CanvasRenderingContext2D,
  layout: WorkshopLayout,
  p: FloorPalette,
  s: number,
  px: Place,
  pz: Place,
): void {
  const merge = layout.zones.find((z) => z.id === "merge");
  if (!merge) return;
  const y = pz(layout.shipDoor.z);
  const from = px(merge.x1 + 0.35);
  ctx.save();
  ctx.setLineDash([s * 0.22, s * 0.16]);
  ctx.lineWidth = Math.max(1.5, s * 0.03);
  ctx.strokeStyle = rgba(p.line, 0.75);
  for (const side of [-0.24, 0.24]) {
    ctx.beginPath();
    ctx.moveTo(from, y + side * s);
    ctx.lineTo(px(layout.bounds.x1), y + side * s);
    ctx.stroke();
  }
  ctx.restore();
}

/** The repair bay: a hazard border round a darker floor. */
function repairBay(
  ctx: CanvasRenderingContext2D,
  layout: WorkshopLayout,
  p: FloorPalette,
  s: number,
  px: Place,
  pz: Place,
): void {
  const { bay } = layout;
  const x = px(bay.x0);
  const y = pz(bay.z0);
  const w = (bay.x1 - bay.x0) * s;
  const h = (bay.z1 - bay.z0) * s;
  const edge = s * 0.11;
  const inner = () => ctx.roundRect(x + edge, y + edge, w - 2 * edge, h - 2 * edge, s * 0.05);
  ctx.fillStyle = p.dark ? "rgba(6, 8, 14, 0.24)" : "rgba(60, 72, 96, 0.09)";
  ctx.beginPath();
  inner();
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, s * 0.1);
  inner();
  ctx.clip("evenodd");
  ctx.fillStyle = hex(p.sign);
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = hex(p.hazard);
  const band = s * 0.12;
  for (let i = -h; i < w; i += band * 2) {
    ctx.beginPath();
    ctx.moveTo(x + i, y + h);
    ctx.lineTo(x + i + band, y + h);
    ctx.lineTo(x + i + band + h, y);
    ctx.lineTo(x + i + h, y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  const size = s * 0.23;
  ctx.font = `700 ${size}px ${FONT}`;
  ctx.letterSpacing = `${size * 0.14}px`;
  ctx.fillStyle = p.paint;
  ctx.fillText("REPAIR BAY", x + w / 2 + size * 0.07, y + h - s * 0.3);
  ctx.letterSpacing = "0px";
}

/** Four corner marks of a square centred at (x, y). */
function corners(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  half: number,
  arm: number,
): void {
  for (const sx of [-1, 1])
    for (const sy of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(x + sx * (half - arm), y + sy * half);
      ctx.lineTo(x + sx * half, y + sy * half);
      ctx.lineTo(x + sx * half, y + sy * (half - arm));
      ctx.stroke();
    }
}

const shade = (p: FloorPalette, a: number) => `rgba(5, 8, 16, ${a * (p.dark ? 1 : 0.42)})`;

/** Soft shadows along the walls: deep at the back and left, faint at the open sides. */
function edgeShade(
  ctx: CanvasRenderingContext2D,
  s: number,
  W: number,
  H: number,
  p: FloorPalette,
): void {
  const wall = (x: number, y: number, dx: number, dy: number, reach: number, a: number) => {
    const g = ctx.createLinearGradient(x, y, x + dx * reach * s, y + dy * reach * s);
    g.addColorStop(0, shade(p, a));
    g.addColorStop(0.35, shade(p, a * 0.4));
    g.addColorStop(1, shade(p, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  };
  wall(0, 0, 0, 1, 1.1, 0.62);
  wall(0, 0, 1, 0, 1, 0.5);
  wall(0, H, 0, -1, 0.3, 0.3);
  wall(W, 0, -1, 0, 0.3, 0.3);
}

/** The shadow under a piece of furniture: a wide faint one and a tight dark one. */
function underShade(
  ctx: CanvasRenderingContext2D,
  at: Point,
  w: number,
  d: number,
  a: number,
  s: number,
  px: Place,
  pz: Place,
  p: FloorPalette,
): void {
  const x = px(at.x - w / 2);
  const y = pz(at.z - d / 2);
  softBox(ctx, x - s * 0.04, y, w * s + s * 0.08, d * s, s * 0.6, shade(p, a * 0.6));
  softBox(ctx, x, y, w * s, d * s, s * 0.16, shade(p, a));
}

/** Where everything that stands in the hall for good meets its floor. */
function contactShadows(
  ctx: CanvasRenderingContext2D,
  layout: WorkshopLayout,
  p: FloorPalette,
  s: number,
  px: Place,
  pz: Place,
): void {
  const under = (at: Point, w: number, d: number, a: number) =>
    underShade(ctx, at, w, d, a, s, px, pz, p);
  const box = (b: Box, a: number) =>
    under({ x: (b.x0 + b.x1) / 2, z: (b.z0 + b.z1) / 2 }, b.x1 - b.x0, b.z1 - b.z0, a);
  for (const station of ["prep", "bench", "review"] as const)
    for (const seat of layout.seats[station])
      if (seat.desk) under(seat.desk, DESK.w - 0.06, DESK.d - 0.06, 0.62);
  for (const seat of layout.seats.merge) if (seat.desk) under(seat.desk, SEAT_PITCH, 0.4, 0.8);
  box(layout.pallet, 0.8);
  box({ ...layout.booth, z1: layout.booth.z0 + BOOTH.d }, 0.85);
}
