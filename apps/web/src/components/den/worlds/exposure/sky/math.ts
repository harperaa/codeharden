export const TAU = Math.PI * 2;

export type Point = [x: number, y: number];

export const clamp = (x: number, low = 0, high = 1) => Math.min(high, Math.max(low, x));
export const mix = (a: number, b: number, u: number) => a + (b - a) * u;

/** 0 before `from`, 1 after `to`, and a soft way in between. */
export function smooth(x: number, from: number, to: number): number {
  const u = clamp((x - from) / (to - from));
  return u * u * (3 - 2 * u);
}

/** The same row of numbers from 0 to 1 for the same seed, every time. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
