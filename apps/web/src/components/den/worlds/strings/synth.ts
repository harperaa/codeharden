import { clamp } from "./math";
import {
  crack,
  pluckedWire,
  resampled,
  roomEcho,
  SAMPLE_RATE,
  softThud,
  woodenBox,
} from "./plucked";

/** One sounding thing: its source, and the gain that can quieten it. */
export interface Voice {
  source: AudioScheduledSourceNode & { playbackRate?: AudioParam };
  gain: GainNode;
}
export interface PluckOptions {
  level: number;
  /** How hard the finger was, 0..1. */
  brightness: number;
  /** -1 left to 1 right. */
  pan: number;
  when?: number;
  decay?: number;
  position?: number;
  /** Bends into its pitch from this one, as a sliding bridge does. */
  from?: number;
}
interface Placed {
  level: number;
  pan: number;
  when?: number;
}

/** How many different plucks are kept ready. */
const KEPT = 70;

/**
 * The instrument's sound: strings on a wooden body in one of two rooms. Works on a live or an
 * offline audio context, so that it can be measured.
 */
export class Synth {
  readonly output: GainNode;
  private readonly bus: GainNode;
  /** The palm: closes over everything at once. */
  private readonly hand: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly direct: GainNode;
  private readonly close: GainNode;
  private readonly hall: GainNode;
  private readonly plucks = new Map<string, AudioBuffer>();
  private readonly alive = new Set<Voice>();

  constructor(readonly context: BaseAudioContext) {
    const { bus, hand, direct, close, hall, output } = {
      bus: this.gain(1),
      hand: this.gain(1),
      direct: this.gain(1),
      close: this.gain(0),
      hall: this.gain(0),
      output: this.gain(1.32),
    };
    Object.assign(this, { bus, hand, direct, close, hall, output });
    this.bus = bus;
    this.hand = hand;
    this.direct = direct;
    this.close = close;
    this.hall = hall;
    this.output = output;
    this.tone = this.filter("highshelf", 2800);
    this.tone.gain.value = -3;

    const body = this.gain(1);
    bus.connect(this.gain(0.62)).connect(body);
    bus
      .connect(this.convolver([woodenBox()]))
      .connect(this.gain(0.7))
      .connect(body);
    const strings = this.filter("highpass", 62);
    body.connect(strings);
    strings.connect(direct).connect(hand);
    const echoes = this.filter("highpass", 170);
    strings.connect(echoes);
    const near = {
      seconds: 0.55,
      brightness: 0.55,
      early: pairs([7, 0.32], [11, 0.24], [17, 0.16]),
    };
    const far = { seconds: 3.4, brightness: 0.3, early: pairs([29, 0.12], [47, 0.1], [71, 0.07]) };
    echoes
      .connect(this.convolver([roomEcho(near), roomEcho(near)]))
      .connect(close)
      .connect(hand);
    echoes
      .connect(this.convolver([roomEcho(far), roomEcho(far)]))
      .connect(hall)
      .connect(hand);
    hand.connect(this.tone).connect(this.compressor()).connect(output);
  }

  // ---- parts ---------------------------------------------------------------------------------

  private gain(value: number): GainNode {
    const node = this.context.createGain();
    node.gain.value = value;
    return node;
  }
  private filter(type: BiquadFilterType, frequency: number, q = 1): BiquadFilterNode {
    const node = this.context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    return node;
  }
  private compressor(): DynamicsCompressorNode {
    const node = this.context.createDynamicsCompressor();
    node.threshold.value = -17;
    node.ratio.value = 3.2;
    node.attack.value = 0.004;
    node.release.value = 0.22;
    node.knee.value = 14;
    return node;
  }
  private buffer(channels: Float32Array[], rate = SAMPLE_RATE): AudioBuffer {
    const length = channels[0]?.length ?? 1;
    const buffer = this.context.createBuffer(channels.length, length, rate);
    channels.forEach((samples, i) => {
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, i);
    });
    return buffer;
  }
  private convolver(channels: Float32Array[]): ConvolverNode {
    const { sampleRate } = this.context;
    const node = this.context.createConvolver();
    node.normalize = false;
    node.buffer = this.buffer(
      channels.map((samples) => resampled(samples, sampleRate)),
      sampleRate,
    );
    return node;
  }
  private sampleSource(buffer: AudioBuffer): AudioBufferSourceNode {
    const node = this.context.createBufferSource();
    node.buffer = buffer;
    return node;
  }
  /** Where a voice goes in: its own level and its place between left and right. */
  private input(level: number, pan: number): GainNode {
    const gain = this.gain(level);
    const panner = this.context.createStereoPanner();
    panner.pan.value = clamp(pan, -0.7, 0.7);
    gain.connect(panner).connect(this.bus);
    return gain;
  }
  private track(source: Voice["source"], gain: GainNode): Voice {
    const voice = { source, gain };
    this.alive.add(voice);
    source.onended = () => {
      this.alive.delete(voice);
      gain.disconnect();
    };
    return voice;
  }

  // ---- sounds --------------------------------------------------------------------------------

  private pluckBuffer(
    frequency: number,
    options: Required<Pick<PluckOptions, "decay" | "position" | "brightness">>,
  ) {
    const brightness = Math.round(options.brightness * 4) / 4;
    const decay = Math.round(options.decay * 2) / 2;
    const { position } = options;
    const key = [frequency.toFixed(1), brightness, position, decay].join("/");
    const kept = this.plucks.get(key);
    if (kept) return kept;
    const seconds = Math.min(3.6, decay * 1.05);
    const made = this.buffer([pluckedWire({ frequency, seconds, brightness, position, decay })]);
    this.plucks.set(key, made);
    const oldest = this.plucks.keys().next().value;
    if (this.plucks.size > KEPT && oldest) this.plucks.delete(oldest);
    return made;
  }

  pluck(frequency: number, options: PluckOptions): Voice {
    const { level, pan, brightness, when = this.context.currentTime, from } = options;
    // Low strings are plucked nearer the bridge: a small speaker plays only their overtones.
    const position = options.position ?? (frequency < 180 ? 0.235 : 0.3);
    const decay = Math.max(0.5, options.decay ?? Math.max(1.3, 4 - frequency / 260));
    const source = this.sampleSource(this.pluckBuffer(frequency, { brightness, position, decay }));
    const gain = this.input(level, pan);
    source.connect(gain);
    if (from) {
      source.playbackRate.setValueAtTime(from / frequency, when);
      source.playbackRate.exponentialRampToValueAtTime(1, when + 0.13);
    }
    source.start(when);
    return this.track(source, gain);
  }

  /** Wire under rising tension: rosin on steel, very quiet, from slack up to its pitch. */
  tension(
    frequency: number,
    seconds: number,
    { level, pan, when = this.context.currentTime, start = 0.42 }: Placed & { start?: number },
  ): void {
    const end = when + seconds;
    const gain = this.input(0, pan);
    const dull = this.filter("lowpass", frequency * 1.4, 2.2);
    dull.frequency.setValueAtTime(frequency * 1.4, when);
    dull.frequency.exponentialRampToValueAtTime(frequency * 5, end);
    dull.connect(gain);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(level, when + seconds * 0.55);
    gain.gain.linearRampToValueAtTime(level * 1.3, when + seconds * 0.94);
    gain.gain.linearRampToValueAtTime(0, end + 0.02);
    for (const [ratio, share] of pairs([1, 0.62], [1.012, 0.34], [2, 0.18])) {
      const source = this.context.createOscillator();
      const pitch = frequency * ratio;
      source.type = "sawtooth";
      source.frequency.setValueAtTime(pitch * start, when);
      source.frequency.exponentialRampToValueAtTime(pitch * 0.86, when + seconds * 0.7);
      source.frequency.exponentialRampToValueAtTime(pitch, end);
      source.connect(this.gain(share)).connect(dull);
      source.start(when);
      source.stop(end + 0.04);
      this.track(source, gain);
    }
  }

  /** A finger resting on a node of the string: only its clear partials ring. */
  harmonic(frequency: number, { level, pan, when = this.context.currentTime }: Placed): void {
    const partials: [ratio: number, share: number, seconds: number][] = [
      [1, 0.5, 3.2],
      [2, 0.26, 2.1],
      [3, 0.1, 1.3],
      [5, 0.035, 0.6],
    ];
    for (const [ratio, share, seconds] of partials) {
      const source = this.context.createOscillator();
      const gain = this.input(0, pan);
      source.frequency.value = frequency * ratio;
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(level * share, when + 0.007);
      gain.gain.setTargetAtTime(0, when + 0.007, seconds / 4.6);
      source.connect(gain);
      source.start(when);
      source.stop(when + seconds * 1.5);
      this.track(source, gain);
    }
    this.pluck(frequency, { level: level * 0.22, brightness: 0.2, pan, when, position: 0.5 });
  }

  /** Steel letting go: a dry crack and a pitch that falls away. */
  snap(frequency: number, { level, pan, when = this.context.currentTime }: Placed): void {
    const source = this.sampleSource(this.buffer([crack()]));
    const gain = this.input(level * 0.7, pan);
    source
      .connect(this.filter("bandpass", 1300, 0.8))
      .connect(this.filter("lowpass", 2600))
      .connect(gain);
    source.start(when);
    this.track(source, gain);
    const falling = this.pluck(frequency, {
      level: level * 1.1,
      brightness: 1,
      pan,
      when,
      decay: 1.2,
      position: 0.12,
    });
    falling.source.playbackRate?.setValueAtTime(1, when);
    falling.source.playbackRate?.exponentialRampToValueAtTime(0.3, when + 0.34);
    falling.gain.gain.setTargetAtTime(0, when + 0.06, 0.13);
  }

  /** The palm: everything is cut in under a tenth of a second; only its soft landing is heard. */
  palm(): void {
    const now = this.context.currentTime;
    const { gain } = this.hand;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + 0.08);
    for (const { source } of this.alive) source.stop(now + 0.1);
    const landing = this.sampleSource(this.buffer([softThud()]));
    const level = this.gain(0.3);
    landing.connect(this.filter("lowpass", 1100)).connect(level).connect(this.tone);
    landing.start(now);
    landing.onended = () => level.disconnect();
  }
  /** The hand is lifted. */
  open(): void {
    const now = this.context.currentTime;
    this.hand.gain.cancelScheduledValues(now);
    this.hand.gain.setTargetAtTime(1, now, 0.02);
  }
  /** Lets whatever still sounds fade quickly: the state was replaced. */
  hush(): void {
    for (const { gain } of this.alive) gain.gain.setTargetAtTime(0, this.context.currentTime, 0.05);
  }

  /** 0 is a close room with someone in it, 1 an empty hall. */
  stand(inHall: number, seconds: number): void {
    const now = this.context.currentTime;
    const glide = (param: AudioParam, to: number) => {
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(to, now + Math.max(0.01, seconds));
    };
    glide(this.close.gain, 0.34 * (1 - inHall));
    glide(this.hall.gain, 0.36 * inHall);
    glide(this.direct.gain, 1 - 0.3 * inHall);
    glide(this.tone.gain, -2.5 - 3 * inHall);
    glide(this.output.gain, 1.04 + 0.28 * inHall);
  }
}

const pairs = (...all: [number, number][]) => all;
