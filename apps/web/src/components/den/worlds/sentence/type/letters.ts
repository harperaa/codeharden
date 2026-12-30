import { FAMILY } from "./metrics";

/** One letter of a word: where it stands, when it came and when it goes. */
export interface Letter {
  text: string;
  element: HTMLElement;
  x: number;
  from: number;
  to: number;
  movedAt: number;
  duration: number;
  /** Null: laid out, but not said yet. */
  bornAt: number | null;
  goneAt: number | null;
  weight: number;
  opacity: number;
  drawnX: number | null;
}

let baseline: number | null = null;
/** Where Geist's baseline sits in a line of height 1, measured once. */
function baselineOffset(): number {
  if (baseline !== null) return baseline;
  const probe = document.createElement("div");
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:400 200px/1 ${FAMILY}`;
  const foot = document.createElement("i");
  foot.style.cssText = "display:inline-block;width:0;height:0";
  probe.append("x", foot);
  document.body.append(probe);
  const { bottom } = foot.getBoundingClientRect();
  baseline = (bottom - probe.getBoundingClientRect().top) / 200 || 0.8;
  probe.remove();
  return baseline;
}
/** Measured again with the font that has just arrived. */
export function forgetBaseline(): void {
  baseline = null;
}

export function createLetter(
  into: HTMLElement,
  text: string,
  x: number,
  bornAt: number | null,
): Letter {
  const element = document.createElement("i");
  element.textContent = text;
  element.style.top = `${-baselineOffset()}em`;
  element.style.opacity = "0";
  into.append(element);
  return {
    text,
    element,
    x,
    bornAt,
    from: x,
    to: x,
    movedAt: 0,
    duration: 0,
    goneAt: null,
    weight: -1,
    opacity: 0,
    drawnX: null,
  };
}

/** Writes only what changed: this runs for every letter of every frame. */
export function drawLetter(letter: Letter, weight: number, opacity: number): void {
  if (letter.x !== letter.drawnX) {
    letter.drawnX = letter.x;
    letter.element.style.left = `${letter.x.toFixed(4)}em`;
  }
  // Steps too small to see, so that a resting word costs nothing.
  const heavy = Math.round(weight / 10) * 10;
  const seen = Math.round(opacity * 25) / 25;
  if (heavy !== letter.weight) {
    letter.weight = heavy;
    letter.element.style.fontWeight = String(heavy);
  }
  if (seen !== letter.opacity) {
    letter.opacity = seen;
    letter.element.style.opacity = String(seen);
  }
}

/** The longest run two lists share, in order, as pairs of indexes. */
export function commonRun<A, B>(
  a: A[],
  b: B[],
  isSame: (one: A, other: B) => boolean,
): [number, number][] {
  const longest = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  const at = (i: number, j: number) => longest[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      (longest[i] as Uint16Array)[j] = isSame(a[i] as A, b[j] as B)
        ? at(i + 1, j + 1) + 1
        : Math.max(at(i + 1, j), at(i, j + 1));
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (isSame(a[i] as A, b[j] as B)) pairs.push([i++, j++]);
    else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return pairs;
}

export const glide = (p: number) => (p < 0.5 ? 16 * p ** 5 : 1 - (-2 * p + 2) ** 5 / 2);
export const ease = (p: number) => p * p * (3 - 2 * p);
