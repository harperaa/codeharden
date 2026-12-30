import { providerMark } from "@/components/common/provider-logos";
import { oklchToSrgb, type Rgb, srgbToHex } from "@/lib/oklch";
import { canvasOf } from "./kit";
import type { FloorPalette } from "./palette";

/**
 * Floor mode's textures (#420), drawn on canvases at runtime so nothing is fetched: the sign
 * text, provider badges, the count displays and the budget dial. The painted floor is
 * `floor-paint.ts`.
 */

export const FONT = `"Geist Variable", system-ui, sans-serif`;
const hex = srgbToHex;

/** Text on a dark sign, one row per label, for an atlas: row i spans v from 1 - (i+1)/n to 1 - i/n. */
export function signAtlas(
  labels: readonly string[],
  p: FloorPalette,
  aspect = 4,
): HTMLCanvasElement {
  const rowH = 64;
  const w = rowH * aspect;
  const canvas = canvasOf(w, rowH * labels.length);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  labels.forEach((label, i) => {
    const y = i * rowH;
    ctx.fillStyle = hex(p.sign);
    ctx.fillRect(0, y, w, rowH);
    ctx.fillStyle = p.signInk;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.letterSpacing = "3px";
    let size = rowH * 0.56;
    ctx.font = `700 ${size}px ${FONT}`;
    const measured = ctx.measureText(label).width;
    if (measured > w * 0.88) size *= (w * 0.88) / measured;
    ctx.font = `700 ${size}px ${FONT}`;
    ctx.fillText(label, w / 2 + 1.5, y + rowH * 0.53);
  });
  return canvas;
}

/** A display: a big number with a caption under it. */
export function displayCanvas(value: string, caption: string, p: FloorPalette): HTMLCanvasElement {
  const canvas = canvasOf(256, 128);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = hex(p.sign);
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = hex(p.lane);
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 250, 122);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = hex(p.lamp.amber);
  ctx.font = `700 64px ${FONT}`;
  ctx.fillText(value, 128, 54);
  ctx.fillStyle = p.signInk;
  ctx.font = `600 20px ${FONT}`;
  ctx.fillText(caption, 128, 104);
  return canvas;
}

/**
 * The ticker under the big screen: today's merges, agents working and items that need you, each
 * a figure with its caption beside it. The last is amber while anything waits on you.
 */
export function paintTicker(
  canvas: HTMLCanvasElement,
  n: { merged: number; working: number; waiting: number },
  p: FloorPalette,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  ctx.fillStyle = "#101216";
  ctx.fillRect(0, 0, w, h);
  const cells: [number, string, string][] = [
    [n.merged, "MERGED TODAY", n.merged > 0 ? hex(p.lamp.green) : "#8b919d"],
    [n.working, "WORKING", n.working > 0 ? "#eceef2" : "#8b919d"],
    [n.waiting, n.waiting === 1 ? "NEEDS YOU" : "NEED YOU", "#8b919d"],
  ];
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  const widths = [0.4, 0.27, 0.33];
  let x = 0;
  cells.forEach(([value, caption, ink], i) => {
    const cw = w * (widths[i] as number);
    const lit = i === 2 && n.waiting > 0;
    if (lit) {
      ctx.fillStyle = hex(p.lane);
      ctx.beginPath();
      ctx.roundRect(x + 10, 14, cw - 24, h - 28, 16);
      ctx.fill();
    } else if (i > 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
      ctx.fillRect(x, 34, 2, h - 68);
    }
    ctx.font = `700 92px ${FONT}`;
    const vw = ctx.measureText(String(value)).width;
    ctx.font = `650 38px ${FONT}`;
    ctx.letterSpacing = "2px";
    const tw = ctx.measureText(caption).width;
    const from = x + (cw - vw - 22 - tw) / 2;
    ctx.fillStyle = lit ? "#1a1408" : "#b9bec8";
    ctx.fillText(caption, from + vw + 22, h / 2 + 4);
    ctx.letterSpacing = "0px";
    ctx.font = `700 92px ${FONT}`;
    ctx.fillStyle = lit ? "#1a1408" : ink;
    ctx.fillText(String(value), from, h / 2 + 4);
    x += cw;
  });
}

/** The sign on intake's door while the factory drains: CLOSED, in white on red. */
export function closedCanvas(p: FloorPalette): HTMLCanvasElement {
  const canvas = canvasOf(240, 80);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = hex(p.lamp.red);
  ctx.fillRect(0, 0, 240, 80);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.strokeRect(6, 6, 228, 68);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `800 46px ${FONT}`;
  ctx.fillText("CLOSED", 120, 43);
  return canvas;
}

/** The budget dial: a round gauge from green through amber to red, its needle at `fraction`. */
export function dialCanvas(fraction: number, p: FloorPalette): HTMLCanvasElement {
  const canvas = canvasOf(256, 256);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const c = 128;
  ctx.fillStyle = hex(p.sign);
  ctx.beginPath();
  ctx.arc(c, c, 124, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f6f4f0";
  ctx.beginPath();
  ctx.arc(c, c, 108, 0, Math.PI * 2);
  ctx.fill();
  const start = Math.PI * 0.75;
  const sweep = Math.PI * 1.5;
  const bands: [number, number, Rgb][] = [
    [0, 0.6, p.lamp.green],
    [0.6, 0.85, p.lamp.amber],
    [0.85, 1, p.lamp.red],
  ];
  ctx.lineWidth = 18;
  for (const [a, b, rgb] of bands) {
    ctx.strokeStyle = hex(rgb);
    ctx.beginPath();
    ctx.arc(c, c, 86, start + sweep * a, start + sweep * b);
    ctx.stroke();
  }
  const angle = start + sweep * Math.min(1, Math.max(0, fraction));
  ctx.strokeStyle = "#1d2129";
  ctx.lineWidth = 8;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(c, c);
  ctx.lineTo(c + Math.cos(angle) * 76, c + Math.sin(angle) * 76);
  ctx.stroke();
  ctx.fillStyle = "#1d2129";
  ctx.beginPath();
  ctx.arc(c, c, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `700 30px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillText(`${Math.round(fraction * 100)}%`, c, c + 64);
  ctx.font = `600 18px ${FONT}`;
  ctx.fillText("BUDGET", c, c + 90);
  return canvas;
}

/** A provider's badge: its mark (or the monogram of its name) on a light disc. */
export function badgeCanvas(
  providerId: string | null,
  name: string | null,
  hue: number,
): HTMLCanvasElement {
  const canvas = canvasOf(128, 128);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#F6F4F0";
  ctx.fillRect(0, 0, 128, 128);
  const mark = providerId ? providerMark(providerId) : undefined;
  if (mark && typeof Path2D !== "undefined") {
    ctx.save();
    ctx.translate(24, 24);
    ctx.scale(80 / 24, 80 / 24);
    for (const path of mark) {
      ctx.fillStyle = path.fill ?? "#1D2129";
      ctx.fill(new Path2D(path.d), path.evenOdd ? "evenodd" : "nonzero");
    }
    ctx.restore();
    return canvas;
  }
  ctx.fillStyle = hex(oklchToSrgb(0.6, 0.14, hue));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `800 76px ${FONT}`;
  ctx.fillText((name || providerId || "?").charAt(0).toUpperCase(), 64, 70);
  return canvas;
}

/** A roll-up door's slats. */
export function slatsCanvas(p: FloorPalette): HTMLCanvasElement {
  const canvas = canvasOf(128, 128);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = hex(p.steel);
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "rgba(0,0,0,0.22)";
  for (let y = 6; y < 128; y += 12) ctx.fillRect(0, y, 128, 2);
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  for (let y = 8; y < 128; y += 12) ctx.fillRect(0, y, 128, 1);
  return canvas;
}

/** The scout's map: the codebase as a few regions on a grid, with pins where it looked. */
export function mapCanvas(p: FloorPalette): HTMLCanvasElement {
  const canvas = canvasOf(256, 128);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#e9e3d3";
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = "rgba(60, 70, 90, 0.18)";
  ctx.lineWidth = 1;
  for (let x = 16; x < 256; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 128);
    ctx.stroke();
  }
  for (let y = 16; y < 128; y += 16) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  const regions: [number, number, number, number, Rgb][] = [
    [18, 14, 80, 46, p.accent.reviewer],
    [110, 20, 70, 60, p.accent.pm],
    [190, 12, 52, 50, p.accent.scout],
    [30, 72, 96, 42, p.lane],
    [150, 86, 86, 30, p.accent.rebaser],
  ];
  for (const [x, y, w, h, rgb] of regions) {
    ctx.fillStyle = `${hex(rgb)}55`;
    ctx.strokeStyle = hex(rgb);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = hex(p.lamp.red);
  for (const [x, y] of [
    [60, 34],
    [146, 52],
    [212, 30],
    [88, 92],
  ] as const) {
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas;
}

/** A small whiteboard with a few marker strokes. */
export function whiteboardCanvas(p: FloorPalette): HTMLCanvasElement {
  const canvas = canvasOf(128, 80);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#fbfbf8";
  ctx.fillRect(0, 0, 128, 80);
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  ctx.strokeStyle = hex(p.accent.reviewer);
  ctx.beginPath();
  ctx.moveTo(16, 22);
  ctx.lineTo(70, 22);
  ctx.moveTo(16, 40);
  ctx.lineTo(54, 40);
  ctx.stroke();
  ctx.strokeStyle = hex(p.lane);
  ctx.beginPath();
  ctx.arc(96, 42, 16, 0, Math.PI * 2);
  ctx.moveTo(16, 58);
  ctx.lineTo(80, 58);
  ctx.stroke();
  return canvas;
}
