import type { Layout } from "./layout";
import { clamp, seeded, TAU } from "./math";
import { groundAt } from "./skyline";

/** One of the other stars: far fainter than any work and without colour, so it never reads as work. */
export interface BackgroundStar {
  radius: number;
  angle: number;
  seed: number;
  /** Only comes out over a truly dark place: the dark factory. */
  faint: boolean;
  gain: number;
  warmth: number;
}

export function backgroundStars(layout: Layout): BackgroundStar[] {
  const wide = layout.shape === "wide";
  const count = wide ? Math.round(clamp((layout.width * layout.height) / 2600, 260, 620)) : 300;
  const skyCorner = Math.hypot(layout.width / 2, layout.horizon - layout.poleY) + 6;
  const far = layout.shape === "phone" ? skyCorner : layout.far;
  const random = seeded(1893);
  return Array.from({ length: count }, () => {
    const radius = Math.sqrt(random()) * far + 3;
    const magnitude = random();
    const faint = random() < 0.62;
    const angle = random() * TAU;
    const seed = random();
    return {
      radius,
      angle,
      seed,
      faint,
      gain: faint ? 0.035 + 0.12 * magnitude ** 3 : 0.07 + 0.23 * magnitude ** 5,
      warmth: random() * 2 - 1,
    };
  });
}

/** A lit window in the valley: other people's homes, there while people are part of the factory. */
export interface Home {
  x: number;
  y: number;
  size: number;
  brightness: number;
  /** When its light goes out as the last people leave, 0..1; the hut's own goes last. */
  leaves: number;
}

export function village(layout: Layout): Home[] {
  const random = seeded(5);
  const count = layout.shape === "wide" ? 26 : 11;
  const homes: Home[] = [];
  for (let i = 0; i < count; i++) {
    const left = i % 4 === 0;
    const u = random();
    const x = left
      ? layout.poleX - layout.width * (0.16 + 0.26 * u)
      : layout.poleX + layout.width * (0.1 + 0.32 * (random() * 0.5 + u * 0.5));
    if (x < 6 || x > layout.width - 6) continue;
    const depth = layout.shape === "wide" ? 17 : 8;
    homes.push({
      x,
      y: groundAt(layout.ridge, x) + 2.5 + random() * random() * depth,
      size: 0.65 + random() * 0.6,
      brightness: 0.45 + random() * 0.95,
      leaves: random(),
    });
  }
  return homes;
}

/** A speck or a hair on the glass, for the light theme's negative. */
export interface Speck {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Below zero it is a clear spot, above zero a dark one. */
  density: number;
  size: number;
}

export function dust(layout: Layout): Speck[] {
  const random = seeded(77);
  const count = Math.round((layout.width * layout.height) / 34_000);
  return Array.from({ length: count }, () => {
    const x0 = random() * layout.width;
    const y0 = random() * layout.height;
    const angle = random() * TAU;
    const length = random() < 0.2 ? 3 + random() * 9 : 0;
    return {
      x0,
      y0,
      x1: x0 + Math.cos(angle) * length,
      y1: y0 + Math.sin(angle) * length,
      density: random() < 0.5 ? -0.1 : 0.16,
      size: 0.4 + random() * 0.5,
    };
  });
}
