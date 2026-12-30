import type { Point } from "../sky/math";
import { type LetterPoint, pointsOf } from "../sky/swarm";

/** One written character and where it stands, in pixels from the world's corner. */
export interface Letter {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The characters of an element's text as they stand on the page, without the spaces. */
export function lettersOf(element: HTMLElement, root: HTMLElement): Letter[] {
  const corner = root.getBoundingClientRect();
  const letters: Letter[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const { segment, index } of graphemes.segment(node.textContent ?? "")) {
      if (!segment.trim()) continue;
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      const box = range.getBoundingClientRect();
      if (box.width === 0) continue;
      letters.push({
        text: segment,
        x: box.left - corner.left,
        y: box.top - corner.top,
        width: box.width,
        height: box.height,
      });
    }
  }
  return letters;
}

/** Drawn at twice its size, so the points lie on the strokes. */
const SCALE = 2;
const STEP = 2;

/** Turns a line of text into points of light lying exactly on its strokes. */
export function lightOf(element: HTMLElement, root: HTMLElement, limit: number): LetterPoint[] {
  const letters = lettersOf(element, root);
  if (letters.length === 0) return [];
  const left = Math.min(...letters.map((l) => l.x)) - 4;
  const top = Math.min(...letters.map((l) => l.y)) - 4;
  const width = Math.ceil(Math.max(...letters.map((l) => l.x + l.width)) - left + 8) * SCALE;
  const height = Math.ceil(Math.max(...letters.map((l) => l.y + l.height)) - top + 8) * SCALE;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];
  const style = getComputedStyle(element);
  context.scale(SCALE, SCALE);
  context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.textBaseline = "middle";
  context.fillStyle = "#fff";
  for (const { text, x, y, height: tall } of letters) {
    context.fillText(text, x - left, y - top + tall / 2 + 0.5);
  }
  const { data } = context.getImageData(0, 0, width, height);
  const places: Point[] = [];
  for (let y = 0; y < height; y += STEP) {
    for (let x = 0; x < width; x += STEP) {
      const alpha = data[(y * width + x) * 4 + 3] ?? 0;
      if (alpha > 120) places.push([left + x / SCALE, top + y / SCALE]);
    }
  }
  return pointsOf(places, limit);
}

export interface Rise {
  /** The line as it will stand, invisible until its letters have arrived. */
  line: HTMLElement;
  /** How far the line will still move, because the conversation is scrolling to it. */
  shift: number;
  field: HTMLElement;
  layer: HTMLElement;
  root: HTMLElement;
}

/**
 * What you wrote leaves the ground and rises to the still point, letter by letter, in the arch that
 * everything in this sky moves in. Resolves when it has arrived.
 */
export async function riseFrom({ line, shift, field, layer, root }: Rise): Promise<void> {
  const target = lettersOf(line, root);
  if (target.length === 0 || target.length > 260) return;
  const corner = root.getBoundingClientRect();
  const from = field.getBoundingClientRect();
  const fieldSize = Number.parseFloat(getComputedStyle(field).fontSize);
  const lineSize = Number.parseFloat(getComputedStyle(line).fontSize);

  // The same text on one line where the field is, to know where each letter comes from.
  const ghost = document.createElement("span");
  ghost.className = "ghost";
  ghost.textContent = line.textContent;
  layer.append(ghost);
  const box = ghost.getBoundingClientRect();
  const x = from.left + from.width / 2 - box.width / 2 - corner.left;
  const y = from.top + from.height / 2 - box.height / 2 - corner.top;
  ghost.style.transform = `translate(${x}px, ${y}px)`;
  const source = lettersOf(ghost, root);
  ghost.remove();

  const half = target.length / 2;
  const spread = Math.min(150, 40 + target.length * 4);
  const flying = target.map((letter, i) => {
    const start = source[i] ?? letter;
    const glyph = document.createElement("b");
    glyph.textContent = letter.text;
    Object.assign(glyph.style, {
      left: `${letter.x}px`,
      top: `${letter.y + shift}px`,
      fontSize: `${lineSize}px`,
      lineHeight: `${letter.height}px`,
    });
    layer.append(glyph);
    const dx = start.x - letter.x;
    const dy = start.y - letter.y - shift + (start.height - letter.height) / 2;
    const begin = `translate(${dx}px, ${dy}px) scale(${fieldSize / lineSize})`;
    const animation = glyph.animate([{ transform: begin }, { transform: "none" }], {
      duration: 980,
      delay: ((i - half) / half) ** 2 * spread,
      easing: "cubic-bezier(.5, 0, .1, 1)",
      fill: "both",
    });
    return { glyph, animation };
  });
  await Promise.allSettled(flying.map(({ animation }) => animation.finished));
  for (const { glyph } of flying) glyph.remove();
}
