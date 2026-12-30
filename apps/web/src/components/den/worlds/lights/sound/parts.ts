/** The few things every sound of the hall is made of: noise, tones, struck metal, and curves. */

/** One sound while it is being made: where to connect, when it begins, how heavy it is. */
export interface Voice {
  readonly context: BaseAudioContext;
  /** What is connected here is heard from its place in the hall. */
  readonly out: AudioNode;
  /** The context's time at which it begins. */
  readonly start: number;
  readonly weight: number;
  readonly seconds: number;
  /** Its loudness over time: the same curve its light follows. */
  readonly level: (seconds: number) => number;
  readonly moments: readonly number[];
  /** Starts a source and stops it again; the voice ends with the last of them. */
  run(source: AudioScheduledSourceNode, from: number, to: number, offset?: number): void;
}

export type NoiseColour = "white" | "pink" | "brown";

/** Nothing sounds exactly the same twice. */
export const vary = (value: number, by: number): number =>
  value * (1 + (Math.random() * 2 - 1) * by);
export const between = (low: number, high: number): number => low + Math.random() * (high - low);

// ---- buffers, made once per context -----------------------------------------------------------

const made = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();

/** A buffer that is worked out the first time somebody asks for it. */
export function buffer(
  context: BaseAudioContext,
  name: string,
  seconds: number,
  fill: (data: Float32Array, rate: number, channel: number) => void,
  channels = 1,
): AudioBuffer {
  const known = made.get(context) ?? new Map<string, AudioBuffer>();
  made.set(context, known);
  const found = known.get(name);
  if (found) return found;
  const { sampleRate } = context;
  const fresh = context.createBuffer(channels, Math.ceil(seconds * sampleRate), sampleRate);
  for (let c = 0; c < channels; c++) fill(fresh.getChannelData(c), sampleRate, c);
  known.set(name, fresh);
  return fresh;
}

/** Fills with noise whose end runs into its beginning, so a loop has no seam. */
export function fillNoise(data: Float32Array, colour: NoiseColour, rate: number): void {
  const seam = Math.floor(Math.min(data.length / 4, rate * 0.4));
  const raw = new Float32Array(data.length + seam);
  let low = 0;
  let [a, b, c] = [0, 0, 0];
  for (let i = 0; i < raw.length; i++) {
    const white = Math.random() * 2 - 1;
    if (colour === "white") raw[i] = white;
    else if (colour === "brown") {
      low = low * 0.992 + white * 0.12;
      raw[i] = low;
    } else {
      a = 0.99765 * a + white * 0.099;
      b = 0.963 * b + white * 0.2965;
      c = 0.57 * c + white * 1.0527;
      raw[i] = (a + b + c + white * 0.1848) * 0.22;
    }
  }
  for (let i = 0; i < data.length; i++) data[i] = raw[i] ?? 0;
  for (let i = 0; i < seam; i++) {
    const k = i / seam;
    const end = raw[data.length + i] ?? 0;
    data[i] = (raw[i] ?? 0) * Math.sqrt(k) + end * Math.sqrt(1 - k);
  }
}

const NOISE_SECONDS = 7;

function noiseSource(context: BaseAudioContext, colour: NoiseColour): AudioBufferSourceNode {
  const source = context.createBufferSource();
  source.buffer = buffer(context, colour, NOISE_SECONDS, (data, rate) =>
    fillNoise(data, colour, rate),
  );
  source.loop = true;
  return source;
}

// ---- nodes ------------------------------------------------------------------------------------

export function noise(v: Voice, colour: NoiseColour, from = v.start, seconds = v.seconds) {
  const source = noiseSource(v.context, colour);
  source.playbackRate.value = vary(1, 0.06);
  v.run(source, from, from + seconds, Math.random() * NOISE_SECONDS);
  return source;
}

export function tone(
  v: Voice,
  type: OscillatorType,
  hz: number,
  from = v.start,
  seconds = v.seconds,
): OscillatorNode {
  const source = v.context.createOscillator();
  source.type = type;
  source.frequency.value = hz;
  v.run(source, from, from + seconds);
  return source;
}

export function gain(context: BaseAudioContext, value = 0): GainNode {
  const node = context.createGain();
  node.gain.value = value;
  return node;
}

export function filter(
  context: BaseAudioContext,
  type: BiquadFilterType,
  hz: number,
  q = 0.7,
): BiquadFilterNode {
  const node = context.createBiquadFilter();
  node.type = type;
  node.frequency.value = hz;
  node.Q.value = q;
  return node;
}

/** Connects them one after the other. */
export function chain(...nodes: AudioNode[]): void {
  nodes.reduce((from, to) => from.connect(to));
}

// ---- curves -----------------------------------------------------------------------------------

/** Follows a curve of seconds, a hundred points a second. It begins and ends in silence. */
export function follow(
  param: AudioParam,
  level: (seconds: number) => number,
  start: number,
  seconds: number,
  peak = 1,
): void {
  const count = Math.max(4, Math.ceil(seconds * 100));
  const curve = new Float32Array(count);
  for (let i = 1; i < count - 1; i++) curve[i] = level((i / (count - 1)) * seconds) * peak;
  param.setValueCurveAtTime(curve, start, seconds);
}

/** Up at once, then down by itself. `fades`: seconds until a third of it is left. */
export function hit(
  param: AudioParam,
  start: number,
  peak: number,
  fades: number,
  attack = 0.002,
): void {
  param.setValueAtTime(0, start);
  param.linearRampToValueAtTime(peak, start + attack);
  param.setTargetAtTime(0, start + attack, fades);
}
/** How long something that fades like that can still be heard. */
export const heardFor = (fades: number): number => fades * 7;

/** The tones a piece of metal has when it is struck: pitch, loudness, and how long each lasts. */
export type Modes = readonly (readonly [hz: number, loud: number, fades: number])[];

export function strike(v: Voice, modes: Modes, at: number, strength: number, attack = 0.002): void {
  const size = vary(1, 0.035);
  for (const [hz, loud, fades] of modes) {
    const level = gain(v.context);
    hit(level.gain, at, loud * strength * vary(1, 0.2), fades, attack);
    chain(tone(v, "sine", hz * size * vary(1, 0.006), at, heardFor(fades)), level, v.out);
  }
}

/** The dull or bright knock of the blow itself. */
export function knock(v: Voice, at: number, strength: number, fades: number, below: number): void {
  const level = gain(v.context);
  hit(level.gain, at, strength, fades, 0.001);
  chain(noise(v, "white", at, heardFor(fades)), filter(v.context, "lowpass", below), level, v.out);
}

/** Many tiny sounds in one buffer: `add` draws one of them into it. */
export function scatter(
  v: Voice,
  seconds: number,
  moments: Iterable<number>,
  sample: (since: number, seed: number) => number,
  each: number,
): AudioBufferSourceNode {
  const { sampleRate } = v.context;
  const count = Math.max(1, Math.ceil((seconds + each) * sampleRate));
  const drawn = v.context.createBuffer(1, count, sampleRate);
  const data = drawn.getChannelData(0);
  const length = Math.floor(each * sampleRate);
  for (const moment of moments) {
    const first = Math.floor(moment * sampleRate);
    const seed = Math.random();
    for (let i = 0; i < length && first + i < count; i++)
      data[first + i] = (data[first + i] ?? 0) + sample(i / sampleRate, seed);
  }
  const source = v.context.createBufferSource();
  source.buffer = drawn;
  v.run(source, v.start, v.start + seconds + each);
  return source;
}
