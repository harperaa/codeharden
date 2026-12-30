/**
 * Sounds made from nothing but arithmetic, as samples: a plucked wire, the wooden box it stands
 * on, and the room around it. Pure; `synth.ts` plays them.
 */

/** Samples a second. Nothing here is higher than about 10 kHz. */
export const SAMPLE_RATE = 32_000;

/** The same noise on every visit. */
export function noiseSource(seed = 20261224): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2147483648 - 1;
  };
}
const noise = noiseSource();

export interface Pluck {
  frequency: number;
  seconds: number;
  /** How hard the finger was, 0..1. */
  brightness: number;
  /** Where along the string it was plucked, 0..1. */
  position: number;
  /** Seconds until it has died away by 60 dB. */
  decay: number;
}

/**
 * One plucked string: a loop of one period that loses a little brightness every time round. The
 * loop is exactly one period long and delays every partial alike (a symmetric filter for the
 * damping, a cubic one for the fraction of a sample), so strings in one scale never beat slowly.
 */
export function pluckedWire({ frequency, seconds, brightness, position, decay }: Pluck) {
  const count = Math.floor(seconds * SAMPLE_RATE);
  const out = new Float32Array(count);
  const damping = 0.4 - 0.3 * brightness;
  const period = SAMPLE_RATE / frequency - 3;
  const size = Math.floor(period);
  const d = 1 + period - size;
  const h0 = (-(d - 1) * (d - 2) * (d - 3)) / 6;
  const h1 = (d * (d - 2) * (d - 3)) / 2;
  const h2 = (-d * (d - 1) * (d - 3)) / 2;
  const h3 = (d * (d - 1) * (d - 2)) / 6;
  // The wire swings in two planes; one of them dies later.
  for (const [level, life] of [
    [0.68, 1],
    [0.32, 1.7],
  ] as const) {
    const line = excited(size, brightness, position);
    const kept = 10 ** (-3 / (frequency * decay * life));
    let at = 0;
    let [a1, a2, b1, b2, c1, c2, c3] = [0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < count; i++) {
      const x = line[at] as number;
      const a = 0.5 * damping * (x + a2) + (1 - damping) * a1;
      const c = 0.5 * damping * (a + b2) + (1 - damping) * b1;
      a2 = a1;
      a1 = x;
      b2 = b1;
      b1 = a;
      line[at] = (h0 * c + h1 * c1 + h2 * c2 + h3 * c3) * kept;
      c3 = c2;
      c2 = c1;
      c1 = c;
      out[i] = (out[i] as number) + x * level;
      at = at + 1 === size ? 0 : at + 1;
    }
  }
  return levelled(out);
}
/** The string as the finger leaves it: a rounded corner that runs both ways, not a click. */
function excited(size: number, brightness: number, position: number): Float32Array {
  const width = Math.max(3, Math.min(size * 0.42, (0.00062 - 0.00042 * brightness) * SAMPLE_RATE));
  const pulse = new Float32Array(size);
  for (let i = 0; i < Math.min(size, width * 2); i++)
    pulse[i] = 0.5 - 0.5 * Math.cos((Math.PI * i) / width) + noise() * 0.05 * brightness;
  const back = Math.max(1, Math.round(size * position));
  const line = pulse.map((v, i) => v - (pulse[(i - back + size) % size] as number));
  const mean = line.reduce((sum, v) => sum + v, 0) / size;
  return line.map((v) => v - mean);
}
const scaleAt = (samples: Float32Array, i: number, by: number) => {
  samples[i] = (samples[i] ?? 0) * by;
};
/** Soft ends, and every string starts equally loud. */
function levelled(out: Float32Array): Float32Array {
  const fade = Math.min(out.length, SAMPLE_RATE * 0.12);
  for (let i = 0; i < fade; i++) scaleAt(out, out.length - 1 - i, i / fade);
  for (let i = 0; i < 40; i++) scaleAt(out, i, i / 40);
  const heard = Math.min(out.length, SAMPLE_RATE * 0.16);
  let energy = 0;
  for (let i = 0; i < heard; i++) energy += (out[i] as number) ** 2;
  const scale = 0.2 / Math.sqrt(energy / heard);
  return out.map((v) => v * scale);
}

/** The box: wooden modes, broad and quick to die, levelled so that no note jumps out. */
export function woodenBox(): Float32Array {
  const modes: [frequency: number, level: number, damping: number][] = [
    [104, 0.5, 70],
    [152, 0.5, 74],
    [205, 0.8, 80],
    [268, 0.86, 88],
    [341, 0.95, 96],
    [428, 0.86, 108],
    [540, 0.6, 120],
    [690, 0.5, 140],
    [905, 0.42, 165],
    [1210, 0.34, 200],
    [1690, 0.24, 240],
    [2350, 0.14, 300],
  ];
  const out = new Float32Array(SAMPLE_RATE * 0.12);
  modes.forEach(([frequency, level, damping], mode) => {
    for (let i = 0; i < out.length; i++) {
      const t = i / SAMPLE_RATE;
      const swing = Math.sin(2 * Math.PI * frequency * t) * Math.exp(-damping * t);
      out[i] = (out[i] as number) + level * (mode % 2 ? -1 : 1) * swing;
    }
  });
  // Its mean loudness over three and a half octaves.
  let mean = 0;
  for (let band = 0; band < 24; band++) {
    const w = (2 * Math.PI * 90 * 12 ** (band / 23)) / SAMPLE_RATE;
    let c = 0;
    let s = 0;
    out.forEach((v, i) => {
      c += v * Math.cos(w * i);
      s += v * Math.sin(w * i);
    });
    mean += Math.hypot(c, s) / 24;
  }
  return out.map((v) => v / mean);
}

export interface Room {
  seconds: number;
  /** How bright its echo starts out, 0..1. */
  brightness: number;
  /** The first reflections: when, in milliseconds, and how loud. */
  early: [milliseconds: number, level: number][];
}
/** One ear's echo of a room: a few reflections, then noise that darkens as it dies. */
export function roomEcho({ seconds, brightness, early }: Room): Float32Array {
  const out = new Float32Array(Math.floor(seconds * 1.15 * SAMPLE_RATE));
  let low = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SAMPLE_RATE;
    low += (noise() - low) * Math.max(0.03, brightness * Math.exp((-t * 2.2) / seconds));
    if (t >= 0.008) out[i] = low * Math.exp((-6.9 * t) / seconds) * Math.min(1, t * 24);
  }
  const energy = Math.sqrt(out.reduce((sum, v) => sum + v * v, 0));
  const echo = out.map((v) => v / energy);
  for (const [milliseconds, level] of early) {
    const at = Math.floor(((milliseconds + Math.abs(noise()) * 1.4) / 1000) * SAMPLE_RATE);
    echo[at] = (echo[at] ?? 0) + level;
  }
  return echo;
}

/** Steel letting go: two dry cracks, rounded. */
export function crack(): Float32Array {
  const out = new Float32Array(Math.floor(SAMPLE_RATE * 0.09));
  return out.map((_, i) => {
    const t = i / SAMPLE_RATE;
    const second = 0.35 * noise() * Math.exp(-(((t - 0.034) / 0.006) ** 2));
    return Math.min(1, t / 0.0025) * noise() * Math.exp(-t / 0.006) + second;
  });
}
/** A palm landing on the strings. */
export function softThud(): Float32Array {
  const out = new Float32Array(Math.floor(SAMPLE_RATE * 0.16));
  let low = 0;
  return out.map((_, i) => {
    const t = i / SAMPLE_RATE;
    low += (noise() - low) * 0.09;
    const wood = 0.42 * Math.sin(2 * Math.PI * 74 * t) * Math.exp(-t * 34);
    const strings = 0.26 * Math.sin(2 * Math.PI * 232 * t) * Math.exp(-t * 52);
    return (low * 1.6 * Math.exp(-t * 42) + wood + strings) * Math.min(1, t * 400);
  });
}

/** The same samples at another rate: a convolver only takes the context's own. */
export function resampled(samples: Float32Array, rate: number): Float32Array {
  const step = SAMPLE_RATE / rate;
  const out = new Float32Array(Math.floor(samples.length / step));
  return out.map((_, i) => {
    const at = i * step;
    const j = Math.floor(at);
    const a = samples[j] ?? 0;
    return (a + ((samples[j + 1] ?? 0) - a) * (at - j)) * step;
  });
}
