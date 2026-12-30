import type { Vec3 } from "./math";

/**
 * How the hall is heard. Each name is one sound of something you can see; the scene says when,
 * where and how heavy, and knows nothing about how it is made (`sound/`).
 */
export type SoundName =
  | "arc"
  | "grind"
  | "scan"
  | "search"
  | "sparks"
  | "pour"
  | "close"
  | "cool"
  | "roll"
  | "switch"
  | "creak"
  | "asks"
  | "beacon"
  | "bolts"
  | "door"
  | "outside"
  | "breaker"
  | "surge"
  | "motor"
  | "tools"
  | "footdoor";

export interface Cue {
  /** Where it is in the hall: decides level, tone, echo and side. */
  at: Vec3;
  /** 0..1: how heavy. */
  weight?: number;
  seconds?: number;
  /** Seconds from now. */
  delay?: number;
  /** Its loudness over time, 0..1, by seconds since the start: the same curve its light follows. */
  level?: (seconds: number) => number;
  /** Moments within it, in seconds from its start: sparks landing, joints passed. */
  moments?: readonly number[];
}

/** A sound that goes on for as long as what it belongs to. */
export interface HeldSound {
  /** `level` 0..1; `at` when it has moved. */
  update(level: number, at?: Vec3): void;
  stop(): void;
}

export interface SoundPort {
  play(name: SoundName, cue: Cue): void;
  hold(name: SoundName, at: Vec3): HeldSound;
  /** The air of the place: how much people are about, and whether it has power, 0..1 each. */
  room(people: number, power: number, seconds: number): void;
  /** Nothing before this moment is heard any more. */
  hush(): void;
}
