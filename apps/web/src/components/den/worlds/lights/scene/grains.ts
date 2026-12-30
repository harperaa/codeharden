import { LAYERS } from "../gl/shaders/growth";
import { FLY } from "../gl/shaders/letters";
import type { Letter, LetterStyle } from "../talk/letters";
import type { Vec3 } from "./math";
import { mix, smooth } from "./math";
import { PIECE } from "./plan";

/** Seconds a letter heats up where it stands, before the first one leaves the page. */
export const HEAT = 0.5;
/** Seconds a grain is on its way from its letter to its home, at least and at most. */
const WAY = [0.55, 0.95] as const;
/** How much letters run into each other on the way down: 0 one by one, 1 all at once. */
const OVERLAP = 0.1;
/** Below 1 the block grows slowly at first and faster towards its end. */
const PACE = 0.78;
/** Grains that find a gap in a side that already stands. */
const LATE = 0.003;
/** Grains of neighbouring layers mix by this much of a layer, or the block would grow in stripes. */
const MIXED = 1.3;
const COLUMNS = 16;
/** The letters are drawn this much finer than the page. */
const SCALE = 3;

/** Seconds from the first grain settling to the last. Every sentence takes about as long. */
export function buildSeconds(letters: number): number {
  return mix(1.25, 1.75, smooth(3, 40, letters)) + 0.2 * smooth(80, 300, letters);
}

/** When the share `order` of all grains has settled, in seconds after the first of them. */
const settlesAt = (order: number, seconds: number) => seconds * order ** PACE;
/** The other way round: what share has settled by then. It is also how high the block stands. */
export const shareAt = (since: number, seconds: number) =>
  Math.min(1, Math.max(0, since / seconds)) ** (1 / PACE);

/**
 * The home of one grain by its turn: the lowest layer first, each from its middle outwards.
 * `heightAt` in shaders/growth.ts is the same rule read the other way.
 */
function homeOf(order: number, random: () => number): Vec3 {
  const layer = Math.min(LAYERS - 1, Math.floor(order * LAYERS));
  const out = Math.sqrt(order * LAYERS - layer);
  const [halfWidth, halfDepth] = [PIECE.width / 2, PIECE.rawDepth / 2];
  // A point on the rectangle that is that far out: more often on its longer sides.
  const onLong = random() < halfWidth / (halfWidth + halfDepth);
  const along = random() * 2 - 1;
  const side = random() < 0.5 ? -1 : 1;
  const x = (onLong ? along : side) * out * halfWidth;
  const z = (onLong ? side : along) * out * halfDepth;
  return [x, PIECE.base + ((layer + random()) / LAYERS) * PIECE.height, z];
}

interface Glyph {
  picture: [left: number, bottom: number, right: number, top: number];
  /** Points inside it, across and up from its middle in parts of its cell, inner ones last. */
  points: { x: number; y: number; inner: number }[];
}

/** Everything the graphics card needs to pour one sentence. */
export interface PourPlan {
  letters: number;
  grains: number;
  /** Per letter: its picture in the atlas. */
  pictures: Float32Array;
  /** Per letter four texels: see `FLIGHTS` in shaders/letters.ts. */
  flights: Float32Array;
  homes: Float32Array;
  places: Float32Array;
  seeds: Float32Array;
  /** Metres a grain is wide while it is part of a letter. */
  grainInLetter: number;
  /** Seconds after the start: the first grain settles, and the last. */
  starts: number;
  ends: number;
}

export interface PourSpace {
  /** A place on the page as a point in the hall, and metres per pixel there. */
  toHall: (x: number, y: number) => Vec3;
  metresPerPixel: number;
  /** The highest point of their way, and where they come apart. */
  crest: Vec3;
  above: Vec3;
}

/** Draws each different letter once and finds the points that make its shape. */
function drawGlyphs(
  letters: Letter[],
  style: LetterStyle,
  font: string,
  canvas: HTMLCanvasElement,
): Map<string, Glyph> {
  const texts = [...new Set(letters.map((l) => l.text))];
  const size = style.size * SCALE;
  const cell = Math.ceil(size * 1.35);
  canvas.width = cell * COLUMNS;
  canvas.height = cell * Math.ceil(texts.length / COLUMNS);
  const { width, height } = canvas;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const glyphs = new Map<string, Glyph>();
  if (!context) return glyphs;
  context.font = `${style.weight} ${size}px ${font}`;
  context.textAlign = "center";
  context.fillStyle = "#fff";
  const cells = texts.map((text, i) => {
    const x = (i % COLUMNS) * cell;
    const y = Math.floor(i / COLUMNS) * cell;
    const metrics = context.measureText(text);
    const line = metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent;
    context.fillText(text, x + cell / 2, y + (cell + line) / 2);
    return { text, x, y };
  });
  const { data } = context.getImageData(0, 0, width, height);
  const ink = (x: number, y: number) => ((data[(y * width + x) * 4 + 3] ?? 0) > 110 ? 1 : 0);
  const near = Math.max(2, Math.round(size * 0.05));
  for (const { text, x, y } of cells) {
    const points: Glyph["points"] = [];
    for (let v = near; v < cell - near; v++)
      for (let u = near; u < cell - near; u++) {
        if (!ink(x + u, y + v)) continue;
        // How far inside the stroke it is: its edge will let go first.
        const around =
          ink(x + u - near, y + v) +
          ink(x + u + near, y + v) +
          ink(x + u, y + v - near) +
          ink(x + u, y + v + near);
        points.push({ x: u / cell - 0.5, y: 0.5 - v / cell, inner: around / 4 });
      }
    const picture: Glyph["picture"] = [
      x / width,
      1 - (y + cell) / height,
      (x + cell) / width,
      1 - y / height,
    ];
    glyphs.set(text, { picture, points });
  }
  return glyphs;
}

/**
 * Plans how a sentence becomes a block: which grain of which letter goes where, and when. All of
 * it is decided here once; from then on only the clock moves.
 */
export function planPour(
  letters: Letter[],
  style: LetterStyle,
  font: string,
  canvas: HTMLCanvasElement,
  space: PourSpace,
  grains: number,
): PourPlan {
  const glyphs = drawGlyphs(letters, style, font, canvas);
  const inkOf = (letter: Letter) => glyphs.get(letter.text)?.points.length ?? 0;
  const ink = letters.reduce((sum, letter) => sum + inkOf(letter), 0) || 1;
  const random = Math.random;

  // Every letter gives grains by how much of it there is, and they settle roughly in its turn.
  const made: { letter: number; x: number; y: number; turn: number; late: boolean }[] = [];
  letters.forEach((letter, i) => {
    const points = glyphs.get(letter.text)?.points ?? [];
    const upTo = Math.round(
      (letters.slice(0, i + 1).reduce((sum, l) => sum + inkOf(l), 0) / ink) * grains,
    );
    while (made.length < upTo && points.length) {
      const point = points[Math.floor(random() * points.length)];
      if (!point) break;
      const late = random() < LATE;
      const turn = (i + point.inner * 0.5 + random() * 0.5) / letters.length;
      const spread = random() * OVERLAP + (late ? random() * 0.3 : 0);
      made.push({ letter: i, x: point.x, y: point.y, turn: turn + spread, late });
    }
  });
  made.sort((a, b) => a.turn - b.turn);

  const seconds = buildSeconds(letters.length);
  const count = made.length;
  const homes = new Float32Array(count * 4);
  const places = new Float32Array(count * 4);
  const seeds = new Float32Array(count);
  const settles = new Float32Array(count);
  const letsGo = new Float32Array(letters.length).fill(Number.POSITIVE_INFINITY);
  made.forEach((grain, i) => {
    settles[i] = settlesAt((i + 1) / count, seconds);
    const leaves = (settles[i] ?? 0) - mix(WAY[0], WAY[1], random());
    places.set([grain.x, grain.y, grain.letter, leaves], i * 4);
    letsGo[grain.letter] = Math.min(letsGo[grain.letter] ?? 0, leaves);
    seeds[i] = random();
  });
  // A letter without ink of its own still travels with its neighbours.
  letsGo.forEach((at, i) => {
    if (!Number.isFinite(at))
      letsGo[i] = settlesAt(i / letters.length, seconds) - (WAY[0] + WAY[1]) / 2;
  });
  const first = Math.min(...letsGo);
  /** So that the first letter leaves the page right after it has heated up. */
  const starts = HEAT + FLY - first;
  made.forEach((grain, i) => {
    const order = i / count;
    const mixed = Math.min(0.9999, Math.max(0, order + ((random() - 0.5) * MIXED) / LAYERS));
    const home = homeOf(grain.late ? order * random() * 0.8 : mixed, random);
    if (grain.late) home[2] = PIECE.rawDepth / 2;
    homes.set([...home, starts + (settles[i] ?? 0)], i * 4);
    places[i * 4 + 3] = starts + (places[i * 4 + 3] ?? 0);
  });

  const pictures = new Float32Array(letters.length * 4);
  const flights = new Float32Array(letters.length * 16);
  const size = style.size * 1.35 * space.metresPerPixel;
  // Many letters in the same air: they spread out, and each is less bright.
  const crowd = smooth(50, 300, letters.length);
  const [spread, bright] = [1 + 2.4 * crowd, 1 - 0.75 * crowd];
  letters.forEach((letter, i) => {
    const a = (i * 0.618) % 1;
    const b = (i * 0.3819) % 1;
    pictures.set(glyphs.get(letter.text)?.picture ?? [0, 0, 0, 0], i * 4);
    const { crest, above } = space;
    const from = space.toHall(letter.x, letter.y);
    const over = [
      crest[0] + (a - 0.5) * 0.7 * spread,
      crest[1] + (b - 0.5) * 0.9 * spread,
      crest[2],
    ] as const;
    const to = [
      above[0] + (a - 0.5) * (3.2 + 1.6 * crowd),
      above[1] + (b - 0.5) * (1.3 + 1.2 * crowd),
      above[2] + (b - 0.5) * 1.2,
    ];
    flights.set([...from, starts + (letsGo[i] ?? 0) - FLY], i * 16);
    flights.set([...over, size], i * 16 + 4);
    flights.set([...to, 0], i * 16 + 8);
    flights.set([(a - 0.5) * 0.5, (b - 0.5) * 0.9, i / letters.length, bright], i * 16 + 12);
  });
  // Grains big enough to close the strokes of a letter, given how many share its ink.
  const cellArea = (size * 4.6 * 1.3) ** 2;
  const cell = Math.ceil(style.size * SCALE * 1.35);
  const inkArea = (ink / (cell * cell)) * cellArea;
  return {
    letters: letters.length,
    grains: count,
    pictures,
    flights,
    homes,
    places,
    seeds,
    grainInLetter: Math.sqrt(inkArea / Math.max(1, count)) * 1.9,
    starts,
    ends: starts + seconds,
  };
}
