import { clamp, mix } from "../scene/math";
import { buffer, chain, filter, gain } from "./parts";

/** How long the hall answers, in seconds. */
const ECHO = 4;
/** Seconds until a third of it is left. */
const FADES = 0.58;

interface Place {
  /** Its loudness on the way out; connect to it. */
  out: GainNode;
  move(heard: { metres: number; across: number }): void;
  leave(): void;
}

/** The size of the hall: what distance does to a sound, the echo, and a ceiling for it all. */
export class Acoustics {
  /** Dry sound goes in here. */
  readonly into: GainNode;
  private readonly echo: GainNode;

  constructor(
    private readonly context: BaseAudioContext,
    out: AudioNode,
  ) {
    this.into = gain(context, 1);
    const ceiling = context.createDynamicsCompressor();
    ceiling.threshold.value = -13;
    ceiling.knee.value = 9;
    ceiling.ratio.value = 7;
    ceiling.attack.value = 0.003;
    ceiling.release.value = 0.22;
    // Nothing in here is ever sharp.
    const mild = filter(context, "highshelf", 5200);
    mild.gain.value = -7;
    chain(this.into, mild, ceiling, out);
    this.echo = gain(context, 1);
    const answer = context.createConvolver();
    answer.normalize = false;
    answer.buffer = hallAnswer(context);
    chain(this.echo, answer, ceiling);
  }

  /** `near`: whatever its place, it is meant for you and is heard as if it were close. */
  place(into: AudioNode, loud: number, heard: { metres: number; across: number }, near: boolean) {
    const { context } = this;
    const out = gain(context, 1);
    const level = gain(context, loud);
    const dull = filter(context, "lowpass", 6000, 0.4);
    const side = context.createStereoPanner();
    const wet = gain(context, 0);
    chain(out, dull, level, side, into);
    chain(side, wet, this.echo);
    const move = ({ metres, across }: { metres: number; across: number }, time: number) => {
      const far = near ? 11 : Math.max(4, metres);
      const now = context.currentTime;
      const to = (param: AudioParam, value: number) =>
        time ? param.setTargetAtTime(value, now, time) : param.setValueAtTime(value, now);
      const echo = 1 - Math.exp(-far / 65);
      to(level.gain, loud / (1 + (far / 27) ** 1.2));
      to(dull.frequency, 620 + 6200 * Math.exp(-far / 46));
      to(side.pan, clamp(across * 1.15, -0.75, 0.75) * (near ? 0.4 : 1));
      to(wet.gain, 0.09 + 0.62 * echo);
    };
    move(heard, 0);
    const place: Place = {
      out,
      move: (next) => move(next, 0.03),
      leave: () => {
        // The echo has it by now; what is left is only silence.
        for (const node of [out, dull, level, side, wet]) node.disconnect();
      },
    };
    return place;
  }

  /** With people about there is more in the hall to swallow the sound. */
  fill(people: number, seconds: number): void {
    const now = this.context.currentTime;
    this.echo.gain.setTargetAtTime(mix(1, 0.6, people), now, Math.max(0.05, seconds / 3));
  }
}

/**
 * The hall's own answer to a clap: a few hard walls first, then a long tail that loses its high
 * notes early. It holds back the lowest ones, which would pile up and bury everything else, and
 * all of it together is as loud as the clap was.
 */
function hallAnswer(context: BaseAudioContext): AudioBuffer {
  const walls = [0.023, 0.041, 0.067, 0.089, 0.127, 0.171];
  return buffer(
    context,
    "hall",
    ECHO,
    (data, rate, channel) => {
      let [slow, slower, bass, energy] = [0, 0, 0, 0];
      const { length } = data;
      const lowest = 1 - Math.exp((-Math.PI * 2 * 170) / rate);
      for (let i = 0; i < length; i++) {
        const t = i / rate;
        const white = Math.random() * 2 - 1;
        const open = 0.06 + 0.42 * Math.exp(-t * 2.4);
        slow += open * (white - slow);
        slower += open * (slow - slower);
        bass += lowest * (slower - bass);
        const sample = (slower - bass) * Math.min(1, t / 0.05) * Math.exp(-t / FADES);
        const ends = Math.min(1, (length - i) / (rate * 0.3));
        data[i] = sample * ends;
        energy += (sample * ends) ** 2;
      }
      const even = 1 / Math.sqrt(energy);
      for (let i = 0; i < length; i++) data[i] = (data[i] ?? 0) * even;
      walls.forEach((at, n) => {
        const first = Math.floor((at + channel * 0.0031 * (n % 2 ? 1 : -0.6)) * rate);
        const wide = Math.ceil(rate * 0.0004);
        for (let i = 0; i < wide; i++)
          data[first + i] =
            (data[first + i] ?? 0) + (0.16 / (1 + n * 0.7)) * Math.sin((i / wide) * Math.PI * 2);
      });
    },
    2,
  );
}
