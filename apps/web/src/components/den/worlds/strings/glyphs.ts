import { clamp } from "./math";

/** Turns the words of an element into the outlines of their letters, where they stand. */

/** The words are drawn this much larger than they are seen before they are traced. */
const SCALE = 3;
/** The opacity that counts as the edge of a letter, of 255. */
const EDGE = 110;
/** Outlines with fewer points are specks. */
const SMALLEST = 10;

/** A closed outline as [x, y] pairs in the world's pixels. */
type Outline = [x: number, y: number][];
export interface TracedLine {
  /** Its outlines from left to right. */
  outlines: Outline[];
  /** The height its letters are pulled straight at. */
  middle: number;
}

type Side = "left" | "right" | "top" | "bottom";
/** Which edges of a cell an outline runs between, by which corners are inside (marching squares). */
const CELLS: Record<number, readonly Side[]> = {
  1: ["left", "bottom"],
  2: ["bottom", "right"],
  3: ["left", "right"],
  4: ["right", "top"],
  5: ["left", "top", "right", "bottom"],
  6: ["bottom", "top"],
  7: ["left", "top"],
  8: ["top", "left"],
  9: ["top", "bottom"],
  10: ["top", "right", "bottom", "left"],
  11: ["top", "right"],
  12: ["right", "left"],
  13: ["right", "bottom"],
  14: ["bottom", "left"],
};

/** Follows the edge of everything opaque in a bitmap. */
function outlinesOf({ data, width, height }: ImageData): Outline[] {
  const opacity = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (data[(y * width + x) * 4 + 3] as number);
  const inside = (x: number, y: number) => opacity(x, y) > EDGE;
  // Every cell edge has a number: first all top edges, then all left ones.
  const upright = width * height;
  const next = new Int32Array(upright * 2).fill(-1);
  for (let y = 0; y < height - 1; y++)
    for (let x = 0; x < width - 1; x++) {
      const corners =
        (inside(x, y) ? 8 : 0) |
        (inside(x + 1, y) ? 4 : 0) |
        (inside(x + 1, y + 1) ? 2 : 0) |
        (inside(x, y + 1) ? 1 : 0);
      const path = CELLS[corners];
      if (!path) continue;
      const cell = y * width + x;
      const edge = {
        top: cell,
        bottom: cell + width,
        left: upright + cell,
        right: upright + cell + 1,
      };
      for (let i = 0; i < path.length; i += 2)
        next[edge[path[i] as Side]] = edge[path[i + 1] as Side];
    }
  /** Where exactly the outline crosses an edge. */
  const crossing = (edge: number): [number, number] => {
    const isUpright = edge >= upright;
    const cell = isUpright ? edge - upright : edge;
    const x = cell % width;
    const y = Math.floor(cell / width);
    const from = opacity(x, y);
    const to = isUpright ? opacity(x, y + 1) : opacity(x + 1, y);
    const share = clamp((EDGE - from) / (to - from || 1));
    return isUpright ? [x, y + share] : [x + share, y];
  };
  const outlines: Outline[] = [];
  for (let start = 0; start < next.length; start++) {
    const outline: Outline = [];
    for (let edge = start; (next[edge] as number) >= 0; ) {
      const following = next[edge] as number;
      outline.push(crossing(edge));
      next[edge] = -1;
      edge = following;
    }
    if (outline.length > SMALLEST) outlines.push(outline);
  }
  return outlines;
}

interface WordLine {
  top: number;
  height: number;
  words: { text: string; left: number }[];
}
/** The words of a text node, line by line as the browser broke them. */
function linesOf(node: Text, origin: DOMRect, size: number): WordLine[] {
  const lines: WordLine[] = [];
  const range = document.createRange();
  for (const match of node.data.matchAll(/\S+/g)) {
    range.setStart(node, match.index);
    range.setEnd(node, match.index + match[0].length);
    const box = range.getClientRects()[0];
    if (!box) continue;
    const word = { text: match[0], left: box.left - origin.left };
    const top = box.top - origin.top;
    const line = lines.at(-1);
    if (line && Math.abs(line.top - top) < size * 0.5) line.words.push(word);
    else lines.push({ top, height: box.height, words: [word] });
  }
  return lines;
}

/** Null when the element holds no plain text, or a canvas can't be read here. */
export function traceWords(element: HTMLElement, root: HTMLElement): TracedLine[] | null {
  const node = element.firstChild;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!(node instanceof Text) || !context) return null;
  const style = getComputedStyle(element);
  const size = Number.parseFloat(style.fontSize);
  const origin = root.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const left = box.left - origin.left - 4;
  const lines = linesOf(node, origin, size);
  if (!lines.length) return null;
  return lines.map((line) => {
    canvas.width = Math.ceil((box.width + 12) * SCALE);
    canvas.height = Math.ceil(line.height * SCALE);
    context.scale(SCALE, SCALE);
    context.font = `${style.fontWeight} ${size}px ${style.fontFamily}`;
    context.letterSpacing = style.letterSpacing;
    context.fontKerning = "normal";
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = context.measureText("x");
    const baseline = (line.height - up - down) / 2 + up;
    for (const word of line.words) context.fillText(word.text, word.left - left, baseline);
    const outlines = outlinesOf(context.getImageData(0, 0, canvas.width, canvas.height)).map(
      (outline) => fromItsLeft(outline.map(([x, y]) => [x / SCALE + left, y / SCALE + line.top])),
    );
    outlines.sort((a, b) => (a[0]?.[0] ?? 0) - (b[0]?.[0] ?? 0));
    return { outlines, middle: line.top + baseline - size * 0.26 };
  });
}

/** Starts and ends an outline at its leftmost point, where the thread comes in and goes on. */
function fromItsLeft(outline: Outline): Outline {
  let start = 0;
  outline.forEach(([x], i) => {
    if (x < (outline[start]?.[0] ?? 0) - 0.01) start = i;
  });
  const turned = [...outline.slice(start), ...outline.slice(0, start)];
  return turned[0] ? [...turned, turned[0]] : turned;
}
