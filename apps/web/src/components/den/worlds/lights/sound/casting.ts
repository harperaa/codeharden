import { chain, filter, gain, hit, knock, strike, tone, type Voice, vary } from "./parts";

/** The last grain has closed the block: one low bell, and the carriage taking the weight. */
export function close(v: Voice): void {
  const { context, start } = v;
  const soft = filter(context, "lowpass", 1700, 0.4);
  soft.connect(v.out);
  for (const [hz, loud, fades] of [
    [98, 0.5, 0.75],
    [146.8, 0.1, 0.5],
    [196.4, 0.22, 0.6],
    [235.6, 0.13, 0.45],
    [294.5, 0.08, 0.32],
    [412, 0.05, 0.2],
    [529, 0.03, 0.13],
  ] as const) {
    const level = gain(context);
    hit(level.gain, start, loud, fades, 0.012);
    chain(tone(v, "sine", hz, start, fades * 7), level, soft);
  }
  const weight = [
    [52, 0.5, 0.12],
    [91, 0.2, 0.08],
  ] as const;
  strike(v, weight, start + 0.06, 1);
  knock(v, start + 0.06, 0.14, 0.03, 420);
}

/** Metal shrinking as it cools: one tick. */
export function tick(v: Voice): void {
  const high = vary(2300, 0.35);
  const metal = [
    [high, 0.09, 0.006],
    [high * 0.41, 0.06, 0.012],
  ] as const;
  strike(v, metal, v.start, 0.4 + 0.6 * v.weight, 0.0008);
}
