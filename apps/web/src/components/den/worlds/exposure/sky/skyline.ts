import { mix, seeded } from "./math";

/** The height of the near ridge and of the far one, for every CSS pixel across. */
export interface Skyline {
  near: Float32Array;
  far: Float32Array;
}

interface Ground {
  shape: "wide" | "phone" | "sideways";
  poleX: number;
  horizon: number;
}

export function skyline(width: number, ground: Ground): Skyline {
  const count = Math.ceil(width) + 2;
  const near = new Float32Array(count);
  const far = new Float32Array(count);
  const random = seeded(11);
  const knots = Array.from({ length: 400 }, () => random() - 0.5);
  const knot = (i: number) => knots[((i % 400) + 400) % 400] ?? 0;
  const noise = (x: number) => {
    const i = Math.floor(x);
    const f = x - i;
    return mix(knot(i), knot(i + 1), f * f * (3 - 2 * f));
  };
  const hill = (x: number, middle: number, spread: number) =>
    Math.exp(-((x - middle) ** 2) / (2 * spread ** 2));
  const scale = ground.shape === "wide" ? 1 : 0.6;

  for (let i = 0; i < count; i++) {
    // A low rise under the pole carries the hut; the ground falls away from it on both sides.
    const x = i - ground.poleX;
    const rise = 15 * hill(x, -14, 170 * scale);
    const fall = 9 * Math.min(1, Math.abs(x) / 620);
    const rough =
      noise(x / 96 + 40) * 9 +
      noise(x / 31 + 90) * 3.6 +
      noise(x / 9 + 160) * 1.5 +
      noise(x / 3.1 + 210) * 0.7;
    near[i] = ground.horizon + (12 - rise + fall - rough * (1 - hill(x, 0, 26))) * scale;

    const peaks =
      34 * hill(x, width * 0.31, width * 0.1) + 20 * hill(x, -width * 0.37, width * 0.13);
    const ragged = noise(x / 120 + 300) * 13 + noise(x / 37 + 20) * 5 + noise(x / 11 + 60) * 1.8;
    far[i] = ground.horizon + (13 - peaks - ragged) * scale;
  }
  return { near, far };
}

/** The ground's height under a place. */
export const groundAt = (ridge: Skyline, x: number) => ridge.near[Math.round(x)] ?? 0;
