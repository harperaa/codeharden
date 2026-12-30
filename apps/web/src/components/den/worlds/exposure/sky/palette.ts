/** Red, green and blue amounts. In the dark theme what a thing gives off, in the light one what its
 * ink or silver takes away from the glass. Values above 1 are over-exposed on purpose. */
export type Light = [red: number, green: number, blue: number];

export interface Palette {
  background: Light;
  waiting: Light;
  working: Light;
  checking: Light;
  needs: Light;
  shipped: Light;
  silver: Light;
  failed: Light;
  /** The letters of a sentence on their way up. */
  words: Light;
  window: Light;
  village: Light;
  /** The same colours in the order of `ArcKind`, for the shader. */
  table: Float32Array;
}

/** What a stretch of an arc records; the numbers are the shader's. */
export const ArcKind = {
  background: 0,
  waiting: 1,
  planning: 2,
  building: 3,
  reviewing: 4,
  checking: 5,
  needs: 6,
  shippedStar: 8,
  broken: 9,
} as const;
export type ArcKind = (typeof ArcKind)[keyof typeof ArcKind];

/** Everything without a meaning is silver: neutral or faintly warm, never blue. */
const NEUTRAL = {
  dark: {
    background: [0.8, 0.8, 0.79],
    waiting: [0.7, 0.7, 0.69],
    checking: [0.95, 0.96, 0.95],
    silver: [0.94, 0.94, 0.92],
    words: [1, 0.99, 0.96],
    village: [1, 0.93, 0.82],
  },
  light: {
    background: [0.56, 0.57, 0.6],
    waiting: [0.7, 0.68, 0.64],
    checking: [1, 0.95, 0.9],
    silver: [1.03, 1.04, 1.07],
    words: [0.97, 0.98, 1],
    village: [0.8, 0.86, 0.95],
  },
} satisfies Record<"dark" | "light", Partial<Record<keyof Palette, Light>>>;

/** Reads the app's status colours where the world stands, so the sky keeps their meaning. */
export function paletteFor(theme: "dark" | "light", element: HTMLElement): Palette {
  const read = tokenReader(element);
  const ink = theme === "dark" ? glowOf : inkOf;
  const amber = ink(read("--primary"), { strength: 1.5, purity: 1.7 });
  const colors = {
    ...NEUTRAL[theme],
    working: ink(read("--status-running"), { strength: 1.28, purity: 2.7 }),
    needs: amber,
    shipped: ink(read("--status-done"), { strength: 1.25, purity: 2 }),
    failed: ink(read("--status-failed"), { strength: 1.5, purity: 2 }),
    window: theme === "dark" ? scaled(amber, 1.28) : scaled(amber, 1.35),
  };
  const table = [
    colors.background,
    colors.waiting,
    colors.working,
    colors.working,
    colors.working,
    colors.checking,
    colors.needs,
    colors.shipped,
    colors.silver,
    colors.failed,
  ];
  return { ...colors, table: Float32Array.from(table.flat()) };
}

const scaled = ([r, g, b]: Light, by: number): Light => [r * by, g * by, b * by];

interface Glow {
  /** How bright its brightest part is; above 1 the middle of a star burns out to white. */
  strength: number;
  /** How far its hue is pushed away from white: light needs more of it than a colour on paper. */
  purity: number;
}

/** A colour as light. */
function glowOf([r, g, b]: Light, { strength, purity }: Glow): Light {
  const brightest = Math.max(r, g, b, 0.01) ** purity;
  return scaled([r ** purity, g ** purity, b ** purity], strength / brightest);
}

/** A colour as ink on glass: how much of each part of the light it keeps back. */
function inkOf([r, g, b]: Light): Light {
  const kept = (part: number) => Math.min(2.2, -Math.log(Math.max(part, 0.11))) * 0.78;
  return [kept(r), kept(g), kept(b)];
}

/** Turns the app's colour tokens, whatever notation they use, into red, green and blue from 0 to 1. */
function tokenReader(element: HTMLElement): (token: string) => Light {
  const style = getComputedStyle(element);
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return (token) => {
    if (!context) return [0.8, 0.8, 0.8];
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = style.getPropertyValue(token).trim() || "#ccc";
    context.fillRect(0, 0, 1, 1);
    const [r = 204, g = 204, b = 204] = context.getImageData(0, 0, 1, 1).data;
    return [r / 255, g / 255, b / 255];
  };
}
