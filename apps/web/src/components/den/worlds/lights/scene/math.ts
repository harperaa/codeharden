export type Vec3 = [x: number, y: number, z: number];
export type Rgb = readonly [r: number, g: number, b: number];

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const mix = (from: number, to: number, k: number) => from + (to - from) * k;
export const mix3 = (a: Vec3, b: Vec3, k: number): Vec3 => [
  mix(a[0], b[0], k),
  mix(a[1], b[1], k),
  mix(a[2], b[2], k),
];

/** Slow, fast, slow: how heavy things travel. */
export const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

/** 0 at `from`, 1 at `to` (either way round), without corners. */
export function smooth(from: number, to: number, value: number): number {
  const k = clamp((value - from) / (to - from));
  return k * k * (3 - 2 * k);
}

/** Restless noise that is the same for the same `seed`: arcs, and old lamps striking. */
export function flicker(at: number, seed = 0): number {
  const value = (n: number) => {
    const s = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const whole = Math.floor(at);
  const part = at - whole;
  return mix(value(whole), value(whole + 1), part * part * (3 - 2 * part));
}

/** The direction from one point to another, one metre long. */
export function towards(from: Vec3, to: Vec3): Vec3 {
  const d: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const length = Math.hypot(...d) || 1;
  return [d[0] / length, d[1] / length, d[2] / length];
}
