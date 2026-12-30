import type { SoundName } from "../scene/sound-port";
import { close, tick } from "./casting";
import { arc, breaker, flip, grind, scan, search, surge } from "./electric";
import { cool, type HeldMaker, motor, pour, roll } from "./held";
import { bolts, creak, door, joint, outside, sparks, tools } from "./metal";
import type { Voice } from "./parts";
import { asks, beacon, footdoor } from "./signals";

interface Entry {
  /** Makes it. A recording could take the place of any single one of these. */
  make: (v: Voice) => void;
  /** How loud it is right in front of you. */
  loud: number;
  /** So many at the same time; more would only be noise. */
  atOnce: number;
  /** An agent at work. All of them share one loudness, so a full hall stays a calm one. */
  work?: boolean;
}

/** Everything that happens once, by name. */
export const EVENTS: Partial<Record<SoundName, Entry>> = {
  arc: { make: arc, loud: 0.34, atOnce: 2, work: true },
  grind: { make: grind, loud: 0.24, atOnce: 2, work: true },
  scan: { make: scan, loud: 0.1, atOnce: 2, work: true },
  search: { make: search, loud: 0.6, atOnce: 2, work: true },
  sparks: { make: sparks, loud: 0.62, atOnce: 5 },
  switch: { make: flip, loud: 0.34, atOnce: 4 },
  creak: { make: creak, loud: 0.45, atOnce: 6 },
  asks: { make: asks, loud: 0.45, atOnce: 1 },
  beacon: { make: beacon, loud: 0.8, atOnce: 1 },
  bolts: { make: bolts, loud: 0.42, atOnce: 3 },
  door: { make: door, loud: 0.3, atOnce: 2 },
  outside: { make: outside, loud: 0.45, atOnce: 1 },
  footdoor: { make: footdoor, loud: 0.22, atOnce: 1 },
  breaker: { make: breaker, loud: 0.32, atOnce: 8 },
  surge: { make: surge, loud: 1.05, atOnce: 1 },
  tools: { make: tools, loud: 0.2, atOnce: 3 },
  close: { make: close, loud: 0.27, atOnce: 2 },
};

/** Everything that goes on for as long as what it belongs to. `fades`: seconds to go. */
export const HELD: Partial<Record<SoundName, { make: HeldMaker; loud: number; fades: number }>> = {
  roll: { make: roll, loud: 0.085, fades: 0.25 },
  pour: { make: pour, loud: 0.62, fades: 0.3 },
  cool: { make: cool, loud: 0.45, fades: 0.3 },
  motor: { make: motor, loud: 0.1, fades: 0.6 },
};

/** The short sounds inside the long ones. */
export const PARTS = {
  joint: { make: joint, loud: 0.09 },
  tick: { make: tick, loud: 0.3 },
} satisfies Record<string, { make: (v: Voice) => void; loud: number }>;
