import { cssToSrgb, type Rgb } from "@/lib/oklch";
import { FULL_TURN, lerp } from "./math";

/**
 * Four atmospheres: dark or light theme, and the factory with someone in the room (software) or
 * with nobody there (dark). In a room with someone in it a lamp stands where the hour says and the
 * whole instrument takes its light. When the last person leaves, the lamp goes with them: what is
 * left is a thin edge on the wire and the light the working strings make by moving.
 */
export interface Atmosphere {
  /** 1 on paper, where strings are ink; 0 where they are light. */
  ink: number;
  ground: Rgb;
  /** The pool of light under the lamp. */
  pool: Rgb;
  grain: number;
  /** How quickly things blur away from the words. */
  focus: number;
  steel: Rgb;
  ambient: number;
  lamp: number;
  lampColor: Rgb;
  lampNarrow: number;
  rim: number;
  rimColor: Rgb;
  rimNarrow: number;
  shadow: number;
  shadowColor: Rgb;
  bright: Rgb;
  /** How much an event lights its string, and how much of it falls on the others. */
  glow: number;
  thrown: number;
  /** What a working string gives off by itself, and the soft edge around it. */
  own: number;
  halo: number;
  /** How much of their glints the resting strings keep while the orchestrator is silent. */
  glint: number;
}
/** The app's colours for what things mean, as numbers for the shaders. */
export interface Meanings {
  working: Rgb;
  asking: Rgb;
  shipped: Rgb;
  failed: Rgb;
}
export type Look = Atmosphere & Meanings;

const hex = (color: string): Rgb => cssToSrgb(color) ?? [0.5, 0.5, 0.5];

const DARK_ROOM: Atmosphere = {
  ink: 0,
  ground: hex("#12100f"),
  pool: hex("#2a2420"),
  grain: 0.007,
  focus: 0.0026,
  steel: hex("#e9e4dc"),
  ambient: 0.11,
  lamp: 2.3,
  lampColor: [1, 0.93, 0.83],
  lampNarrow: 46,
  rim: 0.05,
  rimColor: [0.8, 0.88, 1],
  rimNarrow: 160,
  shadow: 0,
  shadowColor: [0, 0, 0],
  bright: hex("#fff6e8"),
  glow: 0.75,
  thrown: 0.4,
  own: 0.95,
  halo: 0.065,
  glint: 0.42,
};
const DARK_HALL: Atmosphere = {
  ...DARK_ROOM,
  ground: hex("#060709"),
  pool: hex("#0c0f14"),
  grain: 0.005,
  steel: hex("#dfe6ee"),
  ambient: 0.066,
  lamp: 0,
  rim: 2.3,
  rimColor: [0.78, 0.89, 1],
  rimNarrow: 125,
  bright: hex("#eef4ff"),
  glow: 0.95,
  thrown: 1.15,
  glint: 0.4,
};
const PAPER_ROOM: Atmosphere = {
  ink: 1,
  ground: hex("#efe9dd"),
  pool: hex("#fbf7ee"),
  grain: 0.01,
  focus: 0.0016,
  steel: hex("#2b2926"),
  ambient: 0.44,
  lamp: 0.55,
  lampColor: [1, 1, 1],
  lampNarrow: 30,
  rim: 0,
  rimColor: [1, 1, 1],
  rimNarrow: 160,
  shadow: 0.62,
  shadowColor: hex("#6b5a40"),
  bright: hex("#1c1a17"),
  glow: 0.8,
  thrown: 0.2,
  own: 0.8,
  halo: 0,
  glint: 0.6,
};
const PAPER_HALL: Atmosphere = {
  ...PAPER_ROOM,
  ground: hex("#d9dcdd"),
  pool: hex("#e3e6e7"),
  grain: 0.008,
  steel: hex("#23272c"),
  ambient: 0.15,
  lamp: 0,
  rim: 1.3,
  rimNarrow: 150,
  shadow: 0,
  shadowColor: hex("#59616b"),
  bright: hex("#15181c"),
  glow: 1,
  thrown: 0.8,
  glint: 0.42,
};

/** Reads the app's meaning colours where the world stands, so that they follow the theme. */
export function readMeanings(element: HTMLElement): Meanings {
  const style = getComputedStyle(element);
  const token = (name: string, fallback: string) =>
    cssToSrgb(style.getPropertyValue(name)) ?? hex(fallback);
  return {
    working: token("--status-running", "#56baef"),
    asking: token("--primary", "#f59e0b"),
    shipped: token("--status-done", "#5fce8c"),
    failed: token("--status-failed", "#fa706c"),
  };
}

/** `someone`: 1 with a person in the room, 0 in the empty hall. */
export function lookOf(theme: "light" | "dark", someone: number, meanings: Meanings): Look {
  const hall = theme === "dark" ? DARK_HALL : PAPER_HALL;
  const room = theme === "dark" ? DARK_ROOM : PAPER_ROOM;
  // The lamp is carried out first; the thin edge only shows once your eyes are used to the dark.
  const lamp = someone ** 1.3;
  const edge = 1 - (1 - someone) ** 2.6;
  const number = (key: keyof Atmosphere, t = someone) =>
    lerp(hall[key] as number, room[key] as number, t);
  const color = (key: keyof Atmosphere): Rgb => {
    const a = hall[key] as Rgb;
    const b = room[key] as Rgb;
    return [lerp(a[0], b[0], someone), lerp(a[1], b[1], someone), lerp(a[2], b[2], someone)];
  };
  return {
    ...meanings,
    ink: room.ink,
    ground: color("ground"),
    pool: color("pool"),
    grain: number("grain"),
    focus: number("focus"),
    steel: color("steel"),
    ambient: number("ambient"),
    lamp: number("lamp", lamp),
    lampColor: color("lampColor"),
    lampNarrow: number("lampNarrow"),
    rim: number("rim", edge),
    rimColor: color("rimColor"),
    rimNarrow: number("rimNarrow"),
    shadow: number("shadow", lamp),
    shadowColor: color("shadowColor"),
    bright: color("bright"),
    glow: number("glow"),
    thrown: number("thrown"),
    own: number("own"),
    halo: number("halo"),
    glint: number("glint"),
  };
}

const DAY = 24 * 60 * 60 * 1000;
/** The lamp goes once round the strings in a day, like a hand of a clock: noon above, evening right. */
export const hourAngle = (now: number, dayStart: number) =>
  ((now - dayStart) / DAY) * FULL_TURN + Math.PI / 2;
