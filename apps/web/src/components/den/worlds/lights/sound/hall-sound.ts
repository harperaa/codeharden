import { clamp, type Vec3 } from "../scene/math";
import type { Cue, HeldSound, SoundName, SoundPort } from "../scene/sound-port";
import { Acoustics } from "./acoustics";
import { EVENTS, HELD, PARTS } from "./entries";
import { chain, gain, type Voice } from "./parts";
import { Room } from "./room";

/** Where something is for whoever stands in the hall: how far, and where across, -1 to 1. */
export type Ear = (at: Vec3) => { metres: number; across: number };

interface Sounding {
  name: string;
  /** Silences it within a few hundredths of a second. */
  end: () => void;
}

/** Seconds a sound takes to go when it is cut short: too quick to notice, too slow to click. */
const CUT = 0.025;
/**
 * What brings the hall up to where other programs are: a full one is about as loud as Strings, some
 * 8 dB below music, and its air some 20 dB below that music. Measured at the speakers
 * (2026-12-25): without it a full hall was 20 dB below music, and its air not to be heard at all.
 */
const LOUD = 3.5;
/** While something asks for you, everything else steps back. */
const STEP_BACK = { to: 0.42, seconds: 1.5 };

/**
 * The hall as you hear it. Every sound belongs to something seen, begins when that does, and comes
 * from where it is: further away it is quieter, duller, and more echo than sound.
 */
export class HallSound implements SoundPort {
  /** For measuring and recording: the last node before the speakers. */
  readonly output: GainNode;
  private readonly work: GainNode;
  private readonly calls: GainNode;
  private readonly acoustics: Acoustics;
  private readonly air: Room;
  private readonly sounding = new Set<Sounding>();

  constructor(
    readonly context: BaseAudioContext,
    private readonly ear: Ear,
  ) {
    this.output = gain(context, 1);
    const loud = gain(context, LOUD);
    // The door and a surge reach it, and nothing passes it.
    const top = context.createDynamicsCompressor();
    top.threshold.value = -6;
    top.knee.value = 4;
    top.ratio.value = 20;
    top.attack.value = 0.002;
    top.release.value = 0.16;
    chain(loud, top, this.output);
    this.acoustics = new Acoustics(context, loud);
    this.work = gain(context, 1);
    this.calls = gain(context, 1);
    this.work.connect(this.acoustics.into);
    this.calls.connect(this.acoustics.into);
    this.air = new Room(context, top);
  }

  /** A context that hasn't been allowed to run yet would save everything up for later. */
  private get live(): boolean {
    return this.context.state === "running" || "startRendering" in this.context;
  }

  play(name: SoundName, cue: Cue): void {
    const entry = EVENTS[name];
    if (!this.live || !entry) return;
    let [same, working] = [0, 0];
    for (const { name: other } of this.sounding) {
      if (other === name) same++;
      if (EVENTS[other as SoundName]?.work) working++;
    }
    if (same >= entry.atOnce) return;
    const share = entry.work ? 1 / Math.sqrt(1 + working) : 1;
    this.make(name, entry.make, cue, entry.loud * share);
    if (name === "asks") this.stepBack(cue.delay ?? 0);
  }

  private make(name: string, make: (v: Voice) => void, cue: Cue, loud: number): void {
    const asks = name === "asks";
    const place = this.acoustics.place(asks ? this.calls : this.work, loud, this.ear(cue.at), asks);
    make(this.voice(name, place, cue).voice);
  }

  private voice(name: string, place: ReturnType<Acoustics["place"]>, cue: Cue) {
    const { context } = this;
    let running = 0;
    const sources = new Set<AudioScheduledSourceNode>();
    const sounding: Sounding = {
      name,
      end: () => {
        const now = context.currentTime;
        place.out.gain.cancelScheduledValues(now);
        place.out.gain.setTargetAtTime(0, now, CUT / 3);
        for (const source of sources) source.stop(now + CUT * 2);
        this.sounding.delete(sounding);
      },
    };
    this.sounding.add(sounding);
    const voice: Voice = {
      context,
      out: place.out,
      start: context.currentTime + (cue.delay ?? 0) + 0.003,
      weight: clamp(cue.weight ?? 1),
      seconds: cue.seconds ?? 1,
      level: cue.level ?? (() => 1),
      moments: cue.moments ?? [],
      run: (source, from, to, offset = 0) => {
        running++;
        sources.add(source);
        if ("loop" in source) (source as AudioBufferSourceNode).start(from, offset);
        else source.start(from);
        if (Number.isFinite(to)) source.stop(to);
        source.onended = () => {
          sources.delete(source);
          source.disconnect();
          if (--running) return;
          this.sounding.delete(sounding);
          place.leave();
        };
      },
    };
    return { voice, sounding };
  }

  hold(name: SoundName, at: Vec3): HeldSound {
    const entry = HELD[name];
    if (!this.live || !entry) return { update() {}, stop() {} };
    const { context } = this;
    const place = this.acoustics.place(this.work, entry.loud, this.ear(at), false);
    const cue: Cue = { at, seconds: Number.POSITIVE_INFINITY };
    const { voice, sounding } = this.voice(name, place, cue);
    let where = at;
    const also = (part: keyof typeof PARTS, weight: number, delay = 0) => {
      if (this.live)
        this.make(part, PARTS[part].make, { at: where, weight, delay }, PARTS[part].loud);
    };
    const update = entry.make({ ...voice, now: () => context.currentTime, also });
    let over = false;
    return {
      update: (level, moved) => {
        if (over || !this.sounding.has(sounding)) return;
        if (moved) {
          where = moved;
          place.move(this.ear(moved));
        }
        update(level, moved);
      },
      stop: () => {
        if (over) return;
        over = true;
        const now = context.currentTime;
        place.out.gain.setTargetAtTime(0, now, entry.fades / 4);
        setTimeout(sounding.end, entry.fades * 1000);
      },
    };
  }

  private stepBack(delay: number): void {
    const { gain: level } = this.work;
    const start = this.context.currentTime + delay;
    level.cancelScheduledValues(start);
    level.setTargetAtTime(STEP_BACK.to, start, 0.05);
    level.setTargetAtTime(1, start + STEP_BACK.seconds, 0.6);
  }

  room(people: number, power: number, seconds: number): void {
    this.air.set(people, power, seconds);
    this.acoustics.fill(people, seconds);
  }

  hush(): void {
    for (const sounding of [...this.sounding]) sounding.end();
  }

  dispose(): void {
    this.hush();
    this.air.stop();
    this.output.disconnect();
  }
}
