import {
  chain,
  filter,
  follow,
  gain,
  heardFor,
  hit,
  knock,
  strike,
  tone,
  type Voice,
} from "./parts";

/**
 * Something needs you. Two warm notes, once: the only thing in the hall that is in tune, so it is
 * never taken for the work.
 */
export function asks(v: Voice): void {
  const { context } = v;
  const warm = filter(context, "lowpass", 2400, 0.4);
  warm.connect(v.out);
  for (const [hz, late, loud] of [
    [329.63, 0, 1],
    [493.88, 0.17, 0.85],
  ] as const) {
    for (const [times, share, fades] of [
      [1, 0.3, 0.55],
      [2, 0.075, 0.3],
      [3, 0.024, 0.16],
      [4.02, 0.02, 0.06],
    ] as const) {
      const level = gain(context);
      hit(level.gain, v.start + late, share * loud, fades, 0.009);
      chain(tone(v, "sine", hz * times, v.start + late, heardFor(fades)), level, warm);
    }
  }
}

/** Something failed: a relay, then a low horn that comes and goes as the red lamp turns to you. */
export function beacon(v: Voice): void {
  const { context, seconds } = v;
  strike(
    v,
    [
      [96, 0.3, 0.06],
      [290, 0.16, 0.035],
    ],
    v.start,
    1,
  );
  const facing = (s: number) => {
    const k = s / seconds;
    const around = Math.max(0, Math.cos(k * Math.PI * 4)) ** 1.5;
    return Math.min(1, k / 0.08) * Math.min(1, (1 - k) / 0.2) * (0.12 + 0.88 * around);
  };
  const turned = gain(context);
  follow(turned.gain, facing, v.start, seconds, 0.3);
  const round = filter(context, "lowpass", 620, 0.5);
  chain(round, turned, v.out);
  for (const [hz, loud] of [
    [174.61, 0.5],
    [207.65, 0.34],
    [87.31, 0.3],
  ] as const) {
    const part = gain(context, loud);
    chain(tone(v, "sawtooth", hz), part, round);
  }
}

/** The little steel door at the far end: its latch, and later its weight falling shut. */
export function footdoor(v: Voice): void {
  knock(v, v.start, 0.8, 0.012, 2600);
  const latch = [
    [410, 0.4, 0.04],
    [1130, 0.2, 0.02],
  ] as const;
  strike(v, latch, v.start, 1.2);
  const shut = v.start + v.seconds * 0.97;
  const leaf = [
    [73, 1.4, 0.13],
    [127, 0.9, 0.11],
    [262, 0.5, 0.06],
  ] as const;
  strike(v, leaf, shut, 1.4);
  knock(v, shut, 1.3, 0.03, 620);
}
