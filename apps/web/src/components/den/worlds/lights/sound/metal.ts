import {
  between,
  chain,
  filter,
  follow,
  gain,
  knock,
  noise,
  scatter,
  strike,
  tone,
  type Voice,
  vary,
} from "./parts";

const TAU = Math.PI * 2;

/** Sparks on the wet floor: each ticks when it really lands, and hisses for an instant. */
export function sparks(v: Voice): void {
  const last = Math.max(0, ...v.moments);
  const ticks = scatter(
    v,
    last,
    v.moments,
    (since, seed) => {
      const pitch = 2100 + 2700 * ((seed * 7.13) % 1);
      const loud = 0.15 + 0.85 * ((seed * 3.7) % 1) ** 3;
      const tick = Math.sin(TAU * pitch * since) * Math.exp(-since / (0.002 + 0.004 * seed));
      const hiss = (Math.random() * 2 - 1) * 0.35 * Math.exp(-since / 0.016);
      return loud * Math.min(1, since * 5000) * (tick + hiss);
    },
    0.11,
  );
  const level = gain(v.context, 0.1 + 0.06 * v.weight);
  chain(ticks, filter(v.context, "lowpass", 5400), level, v.out);
}

/** The chain and the socket at the end of a swing: metal that sticks, slips, and sticks again. */
export function creak(v: Voice): void {
  const seconds = between(0.34, 0.52);
  const rate = 26 + 30 * v.weight;
  const moments: number[] = [];
  for (let at = 0.01; at < seconds; ) {
    moments.push(at);
    // Quickest in the middle, where it gives way.
    at += vary(1 / (rate * (0.6 + 0.9 * Math.sin((at / seconds) * Math.PI))), 0.12);
  }
  const size = vary(1, 0.07);
  const slips = scatter(
    v,
    seconds,
    moments,
    (since, seed) => {
      const ring =
        Math.sin(TAU * 412 * size * since) * Math.exp(-since / 0.02) +
        Math.sin(TAU * 663 * size * since) * 0.6 * Math.exp(-since / 0.014) +
        Math.sin(TAU * 1210 * size * since) * 0.3 * Math.exp(-since / 0.008);
      return ring * (0.5 + 0.5 * seed) * Math.min(1, since * 4000);
    },
    0.09,
  );
  const level = gain(v.context);
  const whole = seconds + 0.09;
  const shape = (s: number) => Math.min(1, Math.sin(Math.min(1, s / whole) * Math.PI) * 1.4);
  // The swing ends here: half of the creak comes before that moment, half after.
  follow(level.gain, shape, v.start, whole, 0.075 * v.weight);
  chain(slips, level, v.out);
}

const BOLT = [
  [87, 0.8, 0.34],
  [139, 0.55, 0.3],
  [223, 0.42, 0.22],
  [371, 0.28, 0.15],
  [589, 0.13, 0.09],
] as const;

/** The great door's bolts, one on each side of the seam. */
export function bolts(v: Voice): void {
  for (const [late, share] of [
    [0, 1],
    [vary(0.12, 0.2), 0.75],
  ] as const) {
    const at = v.start + late;
    strike(v, BOLT, at, 1.5 * v.weight * share);
    knock(v, at, 0.9 * v.weight * share, 0.03, 800);
  }
}

/** Its leaves on their rollers: fifty tons that get going, run, and stop. */
export function door(v: Voice): void {
  const { context, seconds } = v;
  const running = gain(context);
  const moving = (s: number) =>
    Math.min(1, s / (seconds * 0.35)) * Math.min(1, (seconds - s) / (seconds * 0.22));
  follow(running.gain, moving, v.start, seconds, 1.5 * v.weight);
  chain(running, v.out);
  chain(noise(v, "brown"), filter(context, "lowpass", 150), running);
  const steel = gain(context, 0.5);
  chain(noise(v, "pink"), filter(context, "bandpass", 340, 1.4), steel, running);
  const moments: number[] = [];
  for (let at = 0.05; at < seconds; at += vary(0.12, 0.25)) moments.push(at);
  const over = scatter(
    v,
    seconds,
    moments,
    (since, seed) =>
      (0.3 + 0.7 * seed) * Math.sin(TAU * (96 + 60 * seed) * since) * Math.exp(-since / 0.03),
    0.2,
  );
  const knocks = gain(context, 0.55);
  chain(over, knocks, running);
}

/** What comes in while it stands open: a wide morning, with nothing in particular in it. */
export function outside(v: Voice): void {
  const { context, seconds } = v;
  const open = (s: number) => {
    const k = s / seconds;
    return Math.min(1, k / 0.35) ** 1.4 * Math.min(1, (1 - k) / 0.24) ** 1.2;
  };
  const air = gain(context);
  follow(air.gain, open, v.start, seconds, 0.9 * v.weight);
  chain(air, v.out);
  chain(noise(v, "pink"), filter(context, "bandpass", 430, 0.45), air);
  const light = gain(context, 0.4);
  chain(noise(v, "pink"), filter(context, "bandpass", 1250, 0.6), light, air);
}

/** The forge's tools on their chains: a winch, link after link, and the weight at its end. */
export function tools(v: Voice): void {
  const { context, seconds } = v;
  const winding = (s: number) => Math.min(1, s / 0.15) * Math.min(1, (seconds - s) / 0.15);
  const winch = gain(context);
  follow(winch.gain, winding, v.start, seconds, 0.16);
  chain(tone(v, "triangle", vary(82, 0.03)), filter(context, "lowpass", 420), winch, v.out);
  const moments: number[] = [];
  for (let at = 0.06; at < seconds - 0.05; at += vary(0.071, 0.08)) moments.push(at);
  const links = scatter(
    v,
    seconds,
    moments,
    (since, seed) =>
      (0.5 + 0.5 * seed) *
      (Math.sin(TAU * (720 + 90 * seed) * since) * Math.exp(-since / 0.012) +
        0.5 * Math.sin(TAU * 1330 * since) * Math.exp(-since / 0.007)),
    0.07,
  );
  const chainLevel = gain(context, 0.14);
  chain(links, chainLevel, v.out);
  const end = v.start + seconds;
  const weight = [
    [71, 0.5, 0.16],
    [118, 0.35, 0.12],
    [212, 0.2, 0.08],
  ] as const;
  strike(v, weight, end, 1);
  knock(v, end, 0.3, 0.025, 700);
}

/** One wheel over a joint in the rail. */
export function joint(v: Voice): void {
  const rail = [
    [128, 0.34, 0.06],
    [216, 0.24, 0.05],
    [447, 0.12, 0.03],
    [905, 0.05, 0.016],
  ] as const;
  strike(v, rail, v.start, 0.5 + 0.5 * v.weight);
  knock(v, v.start, 0.16, 0.012, 1300);
}
