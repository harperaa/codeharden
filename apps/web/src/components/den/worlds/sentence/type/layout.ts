import { letters, type Token } from "../grammar/tokens";
import { restWeight, type Shape, shape, tracking, wordSpace } from "./metrics";

/**
 * Setting a page. Given words and a box, find the largest size and the line breaks that make the
 * best looking block: every line about as long as its neighbours, no short last line, no line that
 * ends on an "a" or a "the". Positions are baselines in px, lines aligned by their ink on the left.
 */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Place {
  x: number;
  y: number;
  size: number;
  width: number;
  line: number;
}
export interface Setting {
  size: number;
  places: Place[];
  /** Where the text ends: the baseline just after its last word. */
  end: { x: number; y: number };
  /** Keys of the words that end a line, so the next page can keep its breaks. */
  lineEnds: ReadonlySet<string>;
  top: number;
  bottom: number;
}
export interface LayoutOptions {
  max: number;
  min?: number;
  /** Room in em kept free after the last word, for the full stop and the caret. */
  tail?: number;
  /** The size on the page now; it stays unless changing it is clearly worth the movement. */
  size?: number;
  lineEnds?: ReadonlySet<string> | null;
  /**
   * `balanced`: the best block for these words. `running`: more words will follow, so lines fill
   * one after the other and nothing already read moves. `kept`: the lines exactly as they were.
   */
  flow?: "balanced" | "running" | "kept";
  /** For `running`: how many characters may still come, so the size needn't change each line. */
  expected?: number;
  leading?: number;
}

export const LEADING = 1.03;
/** Extra leading, in lines, where one voice ends and the other begins. */
const PAUSE = 0.3;
/** Your own words are said with more weight than its answers. */
export const MINE = 230;
const LEAN = new Set(
  "a an the to of in on at for and is are has as or it with per where your #".split(" "),
);

type Breaks = { lines: [from: number, to: number][]; cost: number };
type Measured = { width: number; gap: number }[];

export const raisedScale = (size: number) => Math.min(0.8, Math.max(0.17, 17.5 / size));

/** The weight a word's width is taken from: words that breathe reserve the room for it. */
function referenceWeight(token: Token, size: number): number {
  if (token.raised) return 460;
  if (token.hair && size > 60) return 140;
  const rest = restWeight(size) + (token.thin ? -40 : token.mine ? MINE : 0);
  if (token.live) return Math.max(rest, 520);
  if (token.pulse) return Math.max(rest, 400);
  return token.heavy ? 700 : rest;
}

export function shapeOf(token: Token, size: number): Shape {
  if (token.raised) return shape(letters(token.text), 460, 0);
  const loosened = token.live ? 0.66 : token.heavy ? 0.7 : 0.78;
  return shape(letters(token.text), referenceWeight(token, size), tracking(size) * loosened);
}

function measureAll(tokens: Token[], size: number): Measured {
  const space = wordSpace(size);
  const raised = raisedScale(size);
  return tokens.map((token) => ({
    width: shapeOf(token, size).width * (token.raised ? raised : 1),
    gap: token.raised ? 0.035 : token.glued || token.tight ? 0 : space,
  }));
}

/** The cheapest breaks for one size (least squares, with a typographer's penalties). */
function balanced(tokens: Token[], size: number, box: Box, options: LayoutOptions): Breaks | null {
  const { tail = 0.3, lineEnds } = options;
  const room = box.width / size;
  const measured = measureAll(tokens, size);
  const count = tokens.length;
  const best: ({ cost: number; lines: number; from: number } | null)[] = Array(count + 1).fill(
    null,
  );
  best[0] = { cost: 0, lines: 0, from: -1 };
  const total = measured.reduce((sum, word, i) => sum + word.width + (i ? word.gap : 0), 0);
  const aim = Math.min(room, (total / Math.max(1, Math.ceil(total / (room * 0.97)))) * 1.04);
  for (let to = 1; to <= count; to++) {
    const next = tokens[to];
    const last = tokens[to - 1] as Token;
    const isEnd = to === count;
    if (next && (next.glued || last.bind)) continue;
    let width = 0;
    for (let from = to - 1; from >= 0; from--) {
      width += (measured[from]?.width ?? 0) + (from < to - 1 ? (measured[from + 1]?.gap ?? 0) : 0);
      const full = width + (isEnd ? tail : 0);
      if (full > room) {
        if (to - from > 1) break;
        return null;
      }
      const before = best[from];
      const first = tokens[from] as Token;
      if (before && !first.glued) {
        const slack = isEnd ? Math.max(0, aim * 0.45 - full) * 1.3 : Math.abs(aim - width);
        let cost = before.cost + (next?.newline || next?.pause ? 0 : slack * slack);
        if (!isEnd && LEAN.has(last.text.toLowerCase())) cost += 0.5;
        if (!isEnd && last.keep) cost += 9;
        if (!isEnd && next?.tight) cost += 4;
        if (!isEnd && /[,.?]$/.test(last.text)) cost -= 0.25;
        if (!isEnd && lineEnds && !lineEnds.has(last.key)) cost += 0.2;
        if (isEnd && to - from === 1 && count > 2) cost += 3.5;
        const known = best[to];
        if (!known || cost < known.cost) best[to] = { cost, lines: before.lines + 1, from };
      }
      // A line that has to start here can't reach further back.
      if (first.newline || first.pause) break;
    }
  }
  const end = best[count];
  if (!end) return null;
  const lines: Breaks["lines"] = [];
  for (let to = count; to > 0; ) {
    const from = best[to]?.from ?? 0;
    lines.unshift([from, to]);
    to = from;
  }
  return { lines, cost: end.cost / lines.length };
}

function running(tokens: Token[], size: number, box: Box, { tail = 0.3 }: LayoutOptions): Breaks {
  const room = box.width / size;
  const lines: Breaks["lines"] = [];
  let from = 0;
  let width = 0;
  measureAll(tokens, size).forEach((word, i) => {
    const token = tokens[i] as Token;
    const more = (i > from ? word.gap : 0) + word.width;
    const isFull = width + more + (i === tokens.length - 1 ? tail : 0) > room;
    if (i > from && !token.glued && (isFull || token.newline || token.pause)) {
      lines.push([from, i]);
      from = i;
      width = word.width;
    } else width += more;
  });
  lines.push([from, tokens.length]);
  return { lines, cost: 0 };
}

function kept(tokens: Token[]): Breaks {
  const lines: Breaks["lines"] = [];
  tokens.forEach((token, i) => {
    const line = lines.at(-1);
    if (!line || token.newline) lines.push([i, i + 1]);
    else line[1] = i + 1;
  });
  return { lines, cost: 0 };
}

export function layOut(tokens: Token[], box: Box, options: LayoutOptions): Setting {
  const {
    max,
    min = 13,
    size: now = 0,
    flow = "balanced",
    leading = LEADING,
    expected = 0,
  } = options;
  const pauses = tokens.some((token, i) => i > 0 && token.pause) ? PAUSE : 0;
  const breaksAt = (size: number) =>
    flow === "running"
      ? running(tokens, size, box, options)
      : flow === "kept"
        ? kept(tokens)
        : balanced(tokens, size, box, options);
  const isWide = (size: number, lines: number) =>
    (lines - 1 + pauses) * leading * size + size * 0.98 <= box.height;
  const fits = (size: number, more = 0): Breaks | null => {
    const breaks = breaksAt(size);
    if (!breaks || !isWide(size, breaks.lines.length + more)) return null;
    const words = flow === "running" ? measureAll(tokens, size) : [];
    return words.some((word) => word.width > box.width / size) ? null : breaks;
  };
  /** Lines the text will still need when this much of it is to come. */
  const toCome = (size: number) => {
    const so = tokens.reduce((n, token) => n + token.text.length + 1, 0);
    if (!expected || !so) return 0;
    const width = measureAll(tokens, size).reduce((sum, word) => sum + word.width + word.gap, 0);
    return Math.ceil(((width / so) * expected * size) / box.width);
  };

  const held = now && now <= max ? fits(now) : null;
  if (held && flow !== "balanced") return place(tokens, box, now, held.lines, leading);
  let chosen: { size: number; breaks: Breaks } | null = null;
  let largest = 0;
  let score = Number.NEGATIVE_INFINITY;
  for (let size = max; size >= min; size *= 0.98) {
    const breaks = fits(size, flow === "running" ? toCome(size) : 0);
    if (!breaks) continue;
    largest ||= size;
    if (size < largest * 0.84) break;
    const value = size * (1 - Math.min(0.3, Math.max(0, breaks.cost) * 0.035));
    if (value > score) {
      score = value;
      chosen = { size, breaks };
    }
    if (flow !== "balanced") break;
  }
  // Nothing fits: the smallest size, line after line, and the page scrolls or hands it on.
  chosen ??= { size: min, breaks: running(tokens, min, box, options) };
  if (held && held.cost < 2.2 && chosen.size / now < 1.12) chosen = { size: now, breaks: held };
  return place(tokens, box, chosen.size, chosen.breaks.lines, leading);
}

function place(
  tokens: Token[],
  box: Box,
  size: number,
  lines: Breaks["lines"],
  leading: number,
): Setting {
  const measured = measureAll(tokens, size);
  const raised = raisedScale(size);
  const places: Place[] = [];
  const lineEnds = new Set<string>();
  let end = { x: box.x, y: box.y + size * 0.72 };
  let pause = 0;
  lines.forEach(([from, to], line) => {
    const first = tokens[from];
    if (!first) return;
    if (line && first.pause) pause += PAUSE;
    const y = box.y + size * 0.72 + (line + pause) * leading * size;
    let x = box.x - shapeOf(first, size).left * size * (first.raised ? raised : 1);
    for (let i = from; i < to; i++) {
      const word = measured[i];
      const token = tokens[i];
      if (!word || !token) continue;
      if (i > from) x += word.gap * size;
      const width = word.width * size;
      places[i] = token.raised
        ? { x, y: y - size * 0.72 + size * raised * 0.74, size: size * raised, width, line }
        : { x, y, size, width, line };
      x += width;
    }
    const last = tokens[to - 1];
    if (last) lineEnds.add(last.key);
    end = { x, y };
  });
  return { size, places, end, lineEnds, top: box.y, bottom: end.y + size * 0.22 };
}
