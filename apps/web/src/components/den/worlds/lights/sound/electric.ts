import {
  between,
  buffer,
  chain,
  filter,
  follow,
  gain,
  hit,
  knock,
  noise,
  strike,
  tone,
  type Voice,
  vary,
} from "./parts";

const MAINS = 50;

/** Sparks jumping a gap: short, uneven, a hundred or so a second. */
function crackle(v: Voice): AudioBufferSourceNode {
  const seconds = 5;
  const source = v.context.createBufferSource();
  source.buffer = buffer(v.context, "crackle", seconds, (data, rate) => {
    for (
      let at = 0;
      at < data.length;
      at += Math.ceil(rate * (0.002 - Math.log(Math.random()) * 0.008))
    ) {
      const loud = Math.random() ** 3 * (Math.random() < 0.5 ? -1 : 1);
      const fades = rate * between(0.0006, 0.0022);
      for (let i = 0; i < fades * 6 && at + i < data.length; i++)
        data[at + i] =
          (data[at + i] ?? 0) + loud * Math.exp(-i / fades) * (Math.random() * 1.4 - 0.4);
    }
  });
  source.loop = true;
  source.playbackRate.value = vary(1, 0.12);
  v.run(source, v.start, v.start + v.seconds, Math.random() * seconds);
  return source;
}

/** Welding. It buzzes at twice the mains, crackles on top, and stutters with its own light. */
export function arc(v: Voice): void {
  const { context } = v;
  const burning = gain(context);
  follow(burning.gain, v.level, v.start, v.seconds, 0.5 + 0.4 * v.weight);
  chain(burning, filter(context, "lowpass", 5200), v.out);

  const buzz = gain(context, 0.4);
  const pulse = gain(context, 0.45);
  chain(tone(v, "square", vary(MAINS * 2, 0.02)), pulse);
  pulse.connect(buzz.gain);
  const air = gain(context, 0.5);
  chain(noise(v, "white"), filter(context, "bandpass", vary(1900, 0.2), 0.6), buzz, air, burning);
  const body = gain(context, 0.11);
  chain(tone(v, "sawtooth", MAINS * 2), filter(context, "lowpass", 480), body, burning);
  const snaps = gain(context, 0.55);
  chain(crackle(v), filter(context, "highpass", 700), snaps, burning);
}

/** Grinding: a motor that bends under the load, and the bite of the disc. */
export function grind(v: Voice): void {
  const { context } = v;
  const pressed = gain(context);
  follow(pressed.gain, v.level, v.start, v.seconds, 0.45 + 0.55 * v.weight);
  chain(pressed, filter(context, "lowpass", 4600), v.out);

  const pitch = vary(168, 0.05);
  const motor = gain(context, 0.15);
  for (const detune of [1, 1.031]) {
    const turning = tone(v, "sawtooth", pitch * detune);
    // It is slowed as it bites, and runs free again when it lets go.
    turning.frequency.setTargetAtTime(pitch * detune * 0.86, v.start, 0.12);
    turning.frequency.setTargetAtTime(pitch * detune * 1.12, v.start + v.seconds * 0.7, 0.2);
    chain(turning, motor);
  }
  chain(motor, filter(context, "bandpass", 620, 0.5), pressed);
  const bite = gain(context, 0.55);
  chain(noise(v, "white"), filter(context, "bandpass", vary(2500, 0.12), 0.9), bite, pressed);
  const low = gain(context, 0.14);
  chain(noise(v, "brown"), filter(context, "bandpass", 170, 0.7), low, pressed);
}

/** The scanner: a thin glassy hum that slides along with its sheet of light. */
export function scan(v: Voice): void {
  const { context } = v;
  const drawn = gain(context);
  follow(drawn.gain, v.level, v.start, v.seconds, 0.055);
  chain(drawn, v.out);
  const pitch = vary(560, 0.08);
  for (const detune of [1, 1.0058]) {
    const line = tone(v, "sine", pitch * detune);
    line.frequency.linearRampToValueAtTime(pitch * detune * 1.12, v.start + v.seconds);
    line.connect(drawn);
  }
  const breath = filter(context, "bandpass", 1300, 7);
  breath.frequency.setValueAtTime(1300, v.start);
  breath.frequency.exponentialRampToValueAtTime(2900, v.start + v.seconds);
  const thin = gain(context, 1.3);
  chain(noise(v, "white"), breath, thin, drawn);
}

/** The narrow beam: a small servo that turns it twice, as the beam really moves. */
export function search(v: Voice): void {
  const { context } = v;
  for (const [from, to] of [
    [0.11, 0.35],
    [0.54, 0.78],
  ] as const) {
    const start = v.start + from * v.seconds;
    const seconds = (to - from) * v.seconds;
    const moving = gain(context);
    follow(moving.gain, (s) => Math.sin((s / seconds) * Math.PI) ** 0.7, start, seconds, 0.09);
    const turning = tone(v, "triangle", 130, start, seconds);
    turning.frequency.setValueAtTime(130, start);
    turning.frequency.linearRampToValueAtTime(vary(225, 0.08), start + seconds * 0.45);
    turning.frequency.linearRampToValueAtTime(135, start + seconds);
    chain(turning, filter(context, "bandpass", 640, 0.9), moving, v.out);
    const gears = gain(context, 0.35);
    chain(noise(v, "white", start, seconds), filter(context, "bandpass", 1450, 3), gears, moving);
  }
}

/** A relay in the wall or a lamp's own switch. The heavy one has a bulb that has to strike. */
export function flip(v: Voice): void {
  const { weight, start, context } = v;
  knock(v, start, 0.3 + 0.25 * weight, 0.007, 3600);
  strike(
    v,
    [
      [104, 0.5 * weight, 0.045],
      [318, 0.24, 0.03],
      [842, 0.13, 0.018],
    ],
    start,
    0.9,
  );
  knock(v, start + vary(0.034, 0.2), 0.12, 0.006, 2600);
  if (weight < 1) return;
  const striking = gain(context);
  const seconds = 0.42;
  follow(striking.gain, () => (Math.random() > 0.5 ? 1 : 0.1), start + 0.02, seconds, 0.035);
  chain(
    tone(v, "sawtooth", MAINS * 2, start, seconds + 0.05),
    filter(context, "lowpass", 900),
    striking,
    v.out,
  );
}

/** Everything lights up at once: the whole net hums, louder and louder, until it trips. */
export function surge(v: Voice): void {
  const { context, start, seconds } = v;
  const rising = gain(context);
  const cut = 0.03;
  follow(
    rising.gain,
    (s) => (s > seconds - cut ? (seconds - s) / cut : (s / seconds) ** 1.5),
    start,
    seconds,
    0.5,
  );
  const open = filter(context, "lowpass", 260, 0.8);
  open.frequency.setValueAtTime(260, start);
  open.frequency.exponentialRampToValueAtTime(1500, start + seconds);
  chain(open, rising, v.out);
  for (const [times, loud] of [
    [2, 0.4],
    [3, 0.16],
    [4, 0.22],
    [6, 0.12],
  ] as const) {
    const part = gain(context, loud);
    chain(tone(v, "sawtooth", MAINS * times * vary(1, 0.003)), part, open);
  }
}

/** A breaker as big as a door trips: the blow, the metal around it, and a second, lighter contact. */
export function breaker(v: Voice): void {
  const { start, context } = v;
  const strength = 0.45 + 0.55 * v.weight;
  const blow = tone(v, "sine", 64, start, 1.6);
  blow.frequency.setValueAtTime(vary(66, 0.06), start);
  blow.frequency.exponentialRampToValueAtTime(33, start + 0.35);
  const level = gain(context);
  hit(level.gain, start, 0.95 * strength, 0.2, 0.003);
  chain(blow, level, v.out);
  const metal = [
    [143, 0.34, 0.17],
    [231, 0.24, 0.13],
    [394, 0.2, 0.09],
    [618, 0.13, 0.06],
    [1040, 0.07, 0.035],
  ] as const;
  strike(v, metal, start, strength);
  knock(v, start, 0.6 * strength, 0.022, 1700);
  strike(v, metal, start + vary(0.058, 0.15), strength * 0.3);
}
