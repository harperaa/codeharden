/**
 * Type as matter. Geist runs from 100 to 900, and its letters get wider as they get heavier. If a
 * word simply changed weight, everything after it would wobble. So every word is set once, at a
 * reference weight, and each letter keeps the centre it was given: it grows and thins around its
 * own axis, in place. Heavy letters end up close together and light ones open, which is how
 * display type should be spaced anyway.
 */
export const FAMILY = '"Geist Variable", "Geist", system-ui, sans-serif';
const UNIT = 200;
const CACHED = 6000;

interface Measure {
  width: number;
  left: number;
}
/** A word's width, and where each of its letters has its centre, in em. */
export interface Shape {
  width: number;
  centres: number[];
  /** Space left of the first letter's ink, to align lines by what is seen. */
  left: number;
}

let canvas: CanvasRenderingContext2D | null = null;
const measures = new Map<string, Measure>();
const shapes = new Map<string, Shape>();

export const lerp = (from: number, to: number, p: number) => from + (to - from) * p;
export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** Forgets what was measured: a font arrived, or the page is gone. */
export function forgetMeasures(): void {
  measures.clear();
  shapes.clear();
}

/** Settles when Geist can be measured, or after a moment without it: the page never waits long. */
export async function fontsReady(): Promise<void> {
  const fonts = [100, 400, 900].map((weight) => document.fonts.load(`${weight} 100px ${FAMILY}`));
  await Promise.race([
    Promise.allSettled(fonts),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);
  forgetMeasures();
}

function measure(text: string, weight: number): Measure {
  const key = `${weight}|${text}`;
  const known = measures.get(key);
  if (known) return known;
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return { width: text.length * 0.55, left: 0 };
  canvas.font = `${weight} ${UNIT}px ${FAMILY}`;
  canvas.fontKerning = "normal";
  canvas.textRendering = "geometricPrecision";
  const metrics = canvas.measureText(text);
  const result = { width: metrics.width / UNIT, left: -metrics.actualBoundingBoxLeft / UNIT };
  if (measures.size > CACHED) measures.clear();
  measures.set(key, result);
  return result;
}

/** Letterspacing in em: tight at display sizes, none where text is small. */
export const tracking = (size: number) => lerp(0, -0.046, clamp((size - 18) / 90));
export const wordSpace = (size: number) => lerp(0.25, 0.19, clamp((size - 18) / 90));

/** The weight plain words rest at: thin when enormous, sturdy when small. */
const REST: [size: number, weight: number][] = [
  [15, 430],
  [22, 390],
  [40, 320],
  [70, 265],
  [110, 225],
  [170, 180],
  [300, 110],
];
export function restWeight(size: number): number {
  let [size0, weight0] = REST[0] ?? [15, 430];
  if (size <= size0) return weight0;
  for (const [size1, weight1] of REST) {
    if (size <= size1)
      return Math.round(lerp(weight0, weight1, clamp((size - size0) / (size1 - size0 || 1))));
    [size0, weight0] = [size1, weight1];
  }
  return 100;
}

export function shape(parts: string[], weight: number, track: number): Shape {
  const reference = Math.round(weight / 20) * 20;
  const key = `${reference}|${track.toFixed(3)}|${parts.join("\u0001")}`;
  const known = shapes.get(key);
  if (known) return known;
  const centres: number[] = [];
  let run = "";
  let x = 0;
  parts.forEach((part, i) => {
    run += part;
    // The width of the word so far, so that kerning between its letters counts.
    x = measure(run, reference).width + track * i;
    centres.push(x - measure(part, reference).width / 2);
  });
  const result = { width: x + track, centres, left: measure(parts[0] ?? "", reference).left };
  if (shapes.size > CACHED) shapes.clear();
  shapes.set(key, result);
  return result;
}
