import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import type { DenEngine, DenWork, WorldSetting } from "../../model/engine";
import { rememberSound, wantsSound } from "../../model/sound-choice";
import { clamp } from "./math";
import type { Space } from "./space";
import type { Strand } from "./strand";
import { Synth, type Voice } from "./synth";

/**
 * One just scale; with nobody in the hall it is the darker one, a fourth lower. Any two of its
 * notes agree, so whatever the factory plays together sounds like one instrument.
 */
const ROOM = { root: 130.81, steps: [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3] };
const HALL = { root: 98, steps: [1, 6 / 5, 4 / 3, 3 / 2, 9 / 5] };
/** Every step towards main shortens the string: it sounds this many notes higher. */
const STEP_NOTES: Partial<Record<DenWork["step"], number>> = {
  analyze: 1,
  reproduce: 1,
  implement: 2,
  review: 4,
  stopped: 4,
  merge: 5,
  done: 5,
};
/** Each project has its own register. */
const REGISTERS = [3, 0, 6];
/** No two plucks come closer than a hand could play them, in seconds. */
const CLOSEST = 0.085;
const GESTURES = ["pointerdown", "keydown"] as const;

/**
 * What the factory plays: decides when, how loud and how high. Off until the person switches it
 * on, and then silent on every later visit until their first click or key.
 */
export class Sound {
  private synth: Synth | null = null;
  private context: AudioContext | null = null;
  private on = wantsSound();
  private lastPluck = 0;
  private recent: number[] = [];
  private lastTouch = 0;
  private suspending = 0;
  private opening = 0;
  private readonly offHidden: () => void;
  /** What still sounds on each string, and the note it played last. */
  private readonly voices = new Map<Strand, Voice>();
  private readonly notes = new WeakMap<Strand, number>();

  constructor(
    private readonly engine: DenEngine,
    private readonly space: Space,
  ) {
    this.offHidden = onPageHidden(this.followTab);
    if (!this.on) return;
    // Chosen with a click just now; after a reload the browser still remembers older ones.
    if (navigator.userActivation?.isActive) this.start();
    else for (const name of GESTURES) window.addEventListener(name, this.wake, true);
  }
  destroy(): void {
    this.offHidden();
    this.stopWaiting();
    clearTimeout(this.suspending);
    clearTimeout(this.opening);
    // Browsers allow only a few audio contexts: this one goes for good.
    void this.context?.close().catch(() => {});
    this.context = null;
    this.synth = null;
    this.voices.clear();
  }

  readonly setting: WorldSetting = {
    id: "sound",
    label: "Sound",
    hint: "You hear the factory play itself, one string for every piece of work",
    get: () => this.on,
    set: (on) => this.switch(on),
  };

  /** For measuring and recording: the last node before the speakers. */
  get output(): AudioNode | null {
    return this.synth?.output ?? null;
  }

  private switch(on: boolean): void {
    this.on = on;
    rememberSound(on);
    this.stopWaiting();
    clearTimeout(this.suspending);
    if (on) {
      this.start();
      return;
    }
    this.synth?.palm();
    this.suspending = window.setTimeout(() => void this.context?.suspend(), 260);
  }
  private start(): void {
    if (!this.synth) {
      try {
        this.context = new AudioContext({ latencyHint: "interactive" });
        this.synth = new Synth(this.context);
      } catch {
        // No audio device, or too many contexts elsewhere: the strings stay silent.
        this.context = null;
        return;
      }
      this.synth.output.connect(this.context.destination);
      this.synth.stand(this.inHall, 0);
    }
    if (!pageHidden()) void this.context?.resume().catch(() => {});
    this.synth.open();
  }
  private wake = (): void => {
    this.stopWaiting();
    if (this.on) this.start();
  };
  private stopWaiting(): void {
    for (const name of GESTURES) window.removeEventListener(name, this.wake, true);
  }
  private followTab = (): void => {
    if (!this.context || !this.on) return;
    void (pageHidden() ? this.context.suspend() : this.context.resume()).catch(() => {});
  };

  /** The synthesiser while it may be heard, else null. */
  private get playing(): Synth | null {
    return this.on && !pageHidden() && this.context?.state === "running" ? this.synth : null;
  }
  private get inHall(): number {
    return this.engine.state.factory === "software" ? 0 : 1;
  }

  // ---- notes ---------------------------------------------------------------------------------

  private pitch(note: number): number {
    const { root, steps } = this.inHall ? HALL : ROOM;
    const count = steps.length;
    const step = steps[((note % count) + count) % count] as number;
    return root * step * 2 ** Math.floor(note / count);
  }
  private noteOf(work: DenWork, step = work.step): number {
    const project = this.engine.state.projects.findIndex((p) => p.id === work.projectId);
    const register = REGISTERS[Math.max(0, project) % REGISTERS.length] as number;
    return register + Math.floor(work.seed * 2.99) + (STEP_NOTES[step] ?? 0);
  }
  private panOf(strand: Strand): number {
    return clamp((strand.beadX / this.space.width) * 2 - 1, -1, 1) * 0.6;
  }
  /** When the next pluck may sound and how loud: many at once are each quieter. */
  private turn(synth: Synth): { when: number; share: number } | null {
    const now = synth.context.currentTime;
    const when = Math.max(now, this.lastPluck + CLOSEST);
    if (when - now > 0.3) return null;
    this.lastPluck = when;
    this.recent = [...this.recent.filter((at) => now - at < 1.6), now];
    return { when, share: 1 / (1 + 0.28 * (this.recent.length - 1)) };
  }
  /** A string sounds once: what it played before stops when it is plucked again. */
  private replace(strand: Strand, synth: Synth, voice: Voice | null): void {
    this.voices.get(strand)?.gain.gain.setTargetAtTime(0, synth.context.currentTime, 0.02);
    if (voice) this.voices.set(strand, voice);
    else this.voices.delete(strand);
  }

  // ---- what happens to the strings -----------------------------------------------------------

  pluck(strand: Strand, weight: number): void {
    const synth = this.playing;
    const turn = synth && strand.work && this.turn(synth);
    if (!turn || !strand.work) return;
    const note = this.noteOf(strand.work);
    const voice = synth.pluck(this.pitch(note), {
      level: (0.2 + 0.46 * weight) * turn.share,
      brightness: 0.2 + 0.52 * weight,
      pan: this.panOf(strand),
      when: turn.when,
    });
    this.replace(strand, synth, voice);
    this.notes.set(strand, note);
  }

  /** The bridge has slid on: the new note, reached from the old one. */
  step(strand: Strand): void {
    const synth = this.playing;
    const turn = synth && strand.work && this.turn(synth);
    if (!turn || !strand.work) return;
    const note = this.noteOf(strand.work);
    const voice = synth.pluck(this.pitch(note), {
      level: 0.26 * turn.share,
      brightness: 0.2,
      pan: this.panOf(strand),
      when: turn.when,
      from: this.pitch(this.notes.get(strand) ?? note),
    });
    this.replace(strand, synth, voice);
    this.notes.set(strand, note);
  }

  /** A string is tightened, then sounds. */
  tune(strand: Strand, seconds: number): void {
    const synth = this.playing;
    if (!synth || !strand.work) return;
    const note = this.noteOf(strand.work);
    const pan = this.panOf(strand);
    synth.tension(this.pitch(note), seconds, { level: 0.05, pan });
    const when = synth.context.currentTime + seconds;
    const voice = synth.pluck(this.pitch(note), { level: 0.3, brightness: 0.3, pan, when });
    this.replace(strand, synth, voice);
    this.notes.set(strand, note);
  }

  /** A sentence is pulled into a string. */
  weave(work: DenWork, seconds: number): void {
    const pitch = this.pitch(this.noteOf(work));
    this.playing?.tension(pitch, seconds, { level: 0.075, pan: 0, start: 0.3 });
    this.playing?.tension(pitch * 1.5, seconds, { level: 0.03, pan: 0, start: 0.26 });
  }

  /** A held string is let go. */
  release(strand: Strand, strength = 1): void {
    const synth = this.playing;
    if (!synth || !strand.work) return;
    const note = this.noteOf(strand.work);
    const pitch = this.pitch(note);
    const pan = this.panOf(strand);
    const now = synth.context.currentTime;
    const voice = synth.pluck(pitch, {
      level: 0.38 * strength,
      brightness: 0.6,
      pan,
      when: now,
      decay: 4,
    });
    this.replace(strand, synth, voice);
    synth.pluck(pitch / 2, {
      level: 0.34 * strength,
      brightness: 0.45,
      pan: pan * 0.4,
      when: now + 0.008,
      decay: 4,
    });
    synth.pluck(pitch * 1.5, { level: 0.2 * strength, brightness: 0.3, pan, when: now + 0.05 });
    this.notes.set(strand, note);
  }

  /** It ships; when it was your own request, the whole instrument resolves into a chord. */
  ship(strand: Strand, mine: boolean): void {
    const synth = this.playing;
    if (!synth || !strand.work) return;
    const pitch = this.pitch(this.noteOf(strand.work, "implement")) * 2;
    const now = synth.context.currentTime;
    synth.harmonic(pitch, { level: mine ? 0.46 : 0.3, pan: this.panOf(strand), when: now });
    if (!mine) return;
    [0, 3, 5, 7, 8, 10].forEach((note, i) => {
      synth.pluck(this.pitch(note), {
        level: 0.36 - i * 0.025,
        brightness: 0.3,
        pan: -0.5 + i * 0.2,
        when: now + 0.16 + i * 0.125,
        decay: 4,
      });
    });
  }

  snap(strand: Strand): void {
    const synth = this.playing;
    if (!synth || !strand.work) return;
    this.replace(strand, synth, null);
    synth.snap(this.pitch(this.noteOf(strand.work)), { level: 0.42, pan: this.panOf(strand) });
  }

  /** The factory stops: a palm on all strings. */
  damp(): void {
    const synth = this.playing;
    if (!synth) return;
    synth.palm();
    this.voices.clear();
    this.lastPluck = 0;
    clearTimeout(this.opening);
    this.opening = window.setTimeout(() => synth.open(), 700);
  }

  /** The tension comes back, string by string. */
  resume(strands: Strand[]): void {
    const synth = this.playing;
    if (!synth) return;
    synth.open();
    strands.slice(0, 8).forEach((strand, i) => {
      if (!strand.work) return;
      const pitch = this.pitch(this.noteOf(strand.work));
      const pan = this.panOf(strand);
      const when = synth.context.currentTime + i * 0.07;
      synth.tension(pitch, 0.42, { level: 0.035, pan, when, start: 0.7 });
      synth.pluck(pitch, { level: 0.2, brightness: 0.2, pan, when: when + 0.42 });
    });
  }

  /** A hand, or the scout's finger, on a string. While the factory is stopped it only thuds. */
  touch(strand: Strand, amount: number): void {
    const synth = this.playing;
    if (!synth) return;
    const now = synth.context.currentTime;
    if (now - this.lastTouch < 0.045) return;
    this.lastTouch = now;
    const muted = this.engine.state.stopped;
    // The instrument's own strings climb once around the rim.
    const around = Math.round((strand.angle / (Math.PI * 2)) * 11);
    const own = 5 + (((around % 11) + 11) % 11);
    const inFlight = strand.kind === "work" && strand.work;
    synth.pluck(this.pitch(inFlight ? this.noteOf(inFlight) : own), {
      level: 0.3 * clamp(amount) * (muted ? 0.7 : 1),
      brightness: muted ? 0 : 0.2 + 0.3 * amount,
      decay: muted ? 0.25 : 2.5,
      pan: Math.cos(strand.angle) * 0.5,
    });
  }

  /** Someone comes into the room, or the last one leaves. */
  changeRoom(): void {
    this.synth?.stand(this.inHall, this.inHall ? 3 : 1.6);
  }

  reset(): void {
    this.voices.clear();
    this.synth?.hush();
    this.synth?.stand(this.inHall, 0.4);
    this.synth?.open();
  }
}
