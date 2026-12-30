import type { Vec3 } from "../scene/math";
import { buffer, chain, filter, gain, noise, tone, type Voice, vary } from "./parts";

/** A sound without an end of its own, until what it belongs to is over. */
export interface HeldVoice extends Voice {
  now(): number;
  /** One short sound of the same thing, from where it is now. */
  also(name: "joint" | "tick", weight: number, delay?: number): void;
}
export type HeldMaker = (v: HeldVoice) => (level: number, at?: Vec3) => void;

/** How quickly it follows what it is told: smooth, and never more than a picture behind. */
const FOLLOWS = 0.03;
/** Metres between two joints of a rail, and between a carriage's two axles. */
const RAIL = 12;
const AXLES = 2.2;
/** A carriage's top speed in metres per second, which it reports as 1. */
const FULL_SPEED = 28;

/** Wheels on steel. The rumble follows the speed; every joint is crossed when it is crossed. */
export const roll: HeldMaker = (v) => {
  const { context } = v;
  const low = filter(context, "lowpass", 90, 0.6);
  const rumble = gain(context);
  chain(noise(v, "brown"), low, rumble, v.out);
  const steel = gain(context);
  const singing = filter(context, "bandpass", 480, 2);
  chain(noise(v, "pink"), singing, steel, v.out);
  let last: number | null = null;
  return (speed, at) => {
    const now = v.now();
    rumble.gain.setTargetAtTime(0.95 * speed ** 0.7, now, FOLLOWS);
    low.frequency.setTargetAtTime(80 + 190 * speed, now, FOLLOWS);
    steel.gain.setTargetAtTime(0.16 * speed ** 1.3, now, FOLLOWS);
    singing.frequency.setTargetAtTime(420 + 420 * speed, now, FOLLOWS);
    const z = at?.[2] ?? 0;
    if (last !== null && Math.floor(z / RAIL) !== Math.floor(last / RAIL) && speed > 0.02) {
      v.also("joint", 0.4 + 0.6 * speed);
      v.also("joint", 0.3 + 0.5 * speed, Math.min(0.4, AXLES / (speed * FULL_SPEED)));
    }
    last = z;
  };
};

/** Thousands of grains on their way: a fine rush that thickens and rises as the block fills. */
export const pour: HeldMaker = (v) => {
  const { context } = v;
  const seconds = 6;
  const grains = context.createBufferSource();
  grains.buffer = buffer(context, "grains", seconds, (data, rate) => {
    for (let at = 0; at < data.length; at += Math.ceil(-Math.log(Math.random()) * rate * 0.0011)) {
      const loud = (Math.random() * 2 - 1) * Math.random();
      const fades = rate * 0.0007;
      for (let i = 0; i < fades * 5 && at + i < data.length; i++)
        data[at + i] = (data[at + i] ?? 0) + loud * Math.exp(-i / fades);
    }
  });
  grains.loop = true;
  v.run(grains, v.start, Number.POSITIVE_INFINITY, Math.random() * seconds);
  const pitch = filter(context, "bandpass", 700, 0.8);
  const rush = gain(context);
  chain(grains, pitch, rush, v.out);
  const hollow = filter(context, "bandpass", 170, 5);
  const inside = gain(context);
  chain(noise(v, "pink"), hollow, inside, v.out);
  return (filled) => {
    const now = v.now();
    rush.gain.setTargetAtTime(0.1 + 0.5 * filled, now, 0.05);
    pitch.frequency.setTargetAtTime(700 + 2300 * filled ** 1.3, now, 0.05);
    inside.gain.setTargetAtTime(0.35 * filled, now, 0.05);
    hollow.frequency.setTargetAtTime(170 + 260 * filled, now, 0.05);
  };
};

/** The block cools: a breath of heat, and ticks that come further and further apart. */
export const cool: HeldMaker = (v) => {
  const heat = gain(v.context);
  chain(noise(v, "white"), filter(v.context, "bandpass", 2300, 0.7), heat, v.out);
  let next = v.now() + 0.4;
  return (level) => {
    const now = v.now();
    heat.gain.setTargetAtTime(0.02 * level ** 3, now, 0.2);
    if (now < next || level < 0.04) return;
    v.also("tick", level);
    next = now + vary(0.16, 0.6) / Math.max(0.06, level ** 1.6);
  };
};

/** The searchlight's motor: hardly there, and gone when nobody looks for anything. */
export const motor: HeldMaker = (v) => {
  const { context } = v;
  const running = gain(context);
  chain(running, v.out);
  chain(tone(v, "triangle", 97), filter(context, "lowpass", 320), running);
  const gears = gain(context, 0.07);
  chain(tone(v, "sine", 583), gears, running);
  return (level) => running.gain.setTargetAtTime(0.09 * level, v.now(), 0.15);
};
