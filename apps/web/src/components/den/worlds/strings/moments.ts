import type { DenWork } from "../../model/engine";
import type { Instrument } from "./instrument";
import { Spring, shortTurn, type Vec3 } from "./math";
import type { Strand } from "./strand";

/**
 * What the factory does to the strings. Every function here answers one real event of the engine
 * and shows nothing else.
 */

/** How much light is left while the factory stands still. */
export const STOPPED_LIGHT = 0.16;
/** Resting strings that answer another one swing this many times a second at most. */
const NEIGHBOUR_DELAY = 1.15;

const around = (a: Strand, b: Strand) => Math.abs(shortTurn(a.angle - b.angle)) / Math.PI;

/** A tool call: the string is plucked where the work has got to, as hard as the call was heavy. */
export function act(it: Instrument, work: DenWork, weight: number): void {
  const strand = it.working.get(work.id);
  if (!strand || strand.broken || strand.arriving || work.state !== "working") return;
  const rest = 1 - strand.bridge;
  strand.playedAt = performance.now();
  strand.glow = Math.min(1.25, strand.glow * 0.5 + 0.3 + 0.7 * weight);
  strand.glowAt = strand.bridge + rest * 0.2;
  strand.pluck(strand.bridge + rest * (0.3 + 0.14 * work.seed), it.swingFor(strand, weight));
  it.sound.pluck(strand, weight);
}

/** A new step: the bridge slides along, and the shorter string sounds once. */
export function advance(it: Instrument, work: DenWork): void {
  const strand = it.working.get(work.id);
  if (!strand) return;
  strand.place.target = work.place;
  it.tint(strand, work);
  it.moved = true;
  strand.glow = Math.max(strand.glow, 0.5);
  it.after(0.62, () => {
    const free = it.working.get(work.id) === strand && !strand.broken && !strand.bend.target;
    if (!free) return;
    strand.pluck(strand.bridge + (1 - strand.bridge) * 0.3, it.swingFor(strand, 0.12));
    it.sound.step(strand);
  });
}

/** New work: its string is drawn from you to main, tightened, and rings once. */
export function file(it: Instrument, work: DenWork): void {
  if (it.working.has(work.id)) return;
  const strand = it.add(work);
  strand.bead = 0;
  if (it.space.still) {
    strand.opacity = 0;
    return;
  }
  strand.shine = 0;
  strand.reveal.jump(0.02);
  strand.reveal.tune(0.55);
  strand.reveal.target = 1;
  strand.slack.value = 1.6;
  strand.glow = 1;
  strand.glowAt = 0.3;
  strand.tone.bright = 0.9;
  strand.toneRate = 1.8;
  it.sound.tune(strand, 0.75);
  it.after(0.8, () => {
    if (it.working.get(work.id) === strand && !strand.bend.target && !strand.broken)
      strand.pluck(0.5, it.swingFor(strand, 0.35));
  });
}

/** Your sentence has become a line across the screen at height `y`: from there it takes its place. */
export function takeShape(it: Instrument, work: DenWork, y: number): Strand {
  const { space } = it;
  const strand = it.add(work);
  const height = y - space.centerY;
  strand.arriving = {
    line: {
      near: [-space.width / 2 - 40, height, 0],
      far: [space.width / 2 + 40, height, 0],
    },
    t: new Spring(0, 0.62, 0.9),
    // It rings across the screen first.
    holding: true,
  };
  strand.bead = 0;
  strand.glow = 1.25;
  strand.tone.bright = 1;
  strand.toneRate = 0.9;
  strand.held = false;
  const size = 26 * space.measure;
  strand.release((q) => size * Math.exp(-(((q - 0.5) / 0.12) ** 2)));
  it.after(0.55, () => {
    if (!strand.arriving) return;
    strand.arriving.holding = false;
    strand.arriving.t.target = 1;
  });
  it.after(1.9, () => {
    strand.held = true;
    strand.toneRate = 5;
  });
  return strand;
}

/** It needs you: the string turns amber and is drawn towards its answers (`reaching.ts` aims it). */
export function ask(it: Instrument, work: DenWork, now = false): void {
  const strand = it.working.get(work.id);
  if (!strand || strand.broken) return;
  it.tint(strand, work);
  if (strand.awake) strand.damping = 40;
  strand.asking = true;
  strand.askedAt = now ? Number.NEGATIVE_INFINITY : it.time;
  strand.reach = null;
  strand.toneRate = 3;
  if (it.space.still && !now) strand.opacity = 0;
  it.moved = true;
}

/** It was settled: the string is let go, and that swing is the relief. */
export function settle(it: Instrument, work: DenWork): void {
  const strand = it.working.get(work.id);
  // Dropped is told right after: then it fades instead of being let go.
  if (!strand || work.state === "dropped") return;
  const { space } = it;
  strand.asking = false;
  strand.reach = null;
  strand.place.jump(work.place);
  strand.toneRate = 1.7;
  strand.tone.bright = Math.max(strand.tone.bright, 0.3);
  // On a phone its place to ask is nearly outside the view: it goes home while it still rings.
  it.after(space.narrow ? 0.08 : 1.25, () => {
    if (!strand.asking && it.working.get(work.id) === strand) strand.walkHome();
  });
  if (strand.broken) mend(it, strand, work);
  else letGo(it, strand);
  it.tint(strand, work);
}
function letGo(it: Instrument, strand: Strand): void {
  const { space } = it;
  const bent = strand.bend.value;
  const by = strand.bendBy.map((v) => v * bent) as Vec3;
  const pulled = Math.hypot(by[0], by[1]);
  strand.bend.jump(0);
  strand.layOut();
  strand.glow = 1.6;
  strand.glowAt = strand.bendAt;
  it.moved = true;
  if (bent > 0.1 && !space.still) {
    const size = Math.max(space.narrow ? 74 : 1, pulled);
    const at = strand.bendAt;
    strand.held = false;
    strand.release(
      (q) => size * (q < at ? q / at : (1 - q) / (1 - at)),
      [by[0] / size, by[1] / size, by[2] / size],
    );
    strand.damping = 0.7;
    it.after(1.5, () => {
      strand.held = true;
    });
  }
  it.sound.release(strand);
  answer(it, strand, 1.6, 0.5);
  it.waves.push(wave(strand, { reach: 0.5, seconds: 0.8, power: 0.9 }));
}
function mend(it: Instrument, strand: Strand, work: DenWork): void {
  if (!strand.broken) return;
  strand.broken.mending = it.time;
  it.sound.tune(strand, 0.55);
  it.after(it.space.still ? 0.02 : 0.62, () => {
    strand.broken = null;
    strand.looseEnd = null;
    it.tint(strand, it.engine.work(work.id) ?? work);
    strand.glow = 1.2;
    strand.glowAt = strand.bridge;
    it.sound.release(strand);
    if (it.space.still) return;
    strand.held = false;
    const size = 22 * it.space.measure;
    strand.release((q) => size * (q < 0.5 ? q * 2 : 2 - q * 2));
    it.after(1.1, () => {
      strand.held = true;
    });
  });
}

/** It failed: the string snaps and curls, red once, then lies still with its question. */
export function snap(it: Instrument, work: DenWork, now = false): void {
  const strand = it.working.get(work.id);
  if (!strand || strand.broken) return;
  if (strand.awake) strand.rest();
  strand.bend.jump(0);
  strand.asking = work.need !== null;
  strand.reach = null;
  strand.looseEnd = null;
  strand.layOut();
  strand.broken = {
    at: now ? Number.NEGATIVE_INFINITY : it.time,
    along: it.space.along(strand.line, work.place),
    mending: null,
  };
  it.tint(strand, work);
  strand.tone.working = 0;
  strand.toneRate = 1.5;
  it.moved = true;
  if (now) return;
  strand.tone.failed = 1;
  strand.toneTarget.failed = 0;
  strand.glow = 1.2;
  strand.glowAt = strand.broken.along;
  it.sound.snap(strand);
}

/** Dropped, or gone without a word: it fades out where it is. */
export function leave(it: Instrument, strand: Strand, id: string, seconds: number): void {
  it.working.delete(id);
  it.leaving.add(strand);
  strand.asking = false;
  strand.toneTarget.asking = 0;
  strand.toneTarget.working = 0;
  strand.opacityTarget = 0;
  strand.fadeRate = 2.2;
  it.after(seconds, () => remove(it, strand));
}
function remove(it: Instrument, strand: Strand): void {
  if (strand.awake) strand.rest();
  it.leaving.delete(strand);
  it.moved = true;
}

/** It ships: it rings as a harmonic, green, says what it was, and becomes part of the instrument. */
export function ship(it: Instrument, work: DenWork): void {
  const strand = it.working.get(work.id);
  if (!strand) {
    it.keep(it.freeRestingNear(it.side(work.projectId).middle), work);
    return;
  }
  const mine = work.source === "you";
  const into = it.freeRestingNear(strand.angle);
  into.work = work;
  strand.work = work;
  strand.asking = false;
  strand.bend.jump(0);
  strand.broken = null;
  strand.place.target = 1;
  strand.toneTarget.working = 0;
  strand.toneTarget.asking = 0;
  strand.toneRate = 9;
  it.working.delete(work.id);
  it.leaving.add(strand);
  it.after(it.space.still ? 0 : 0.42, () => {
    strand.beadTarget = 0;
    strand.tone.shipped = 1;
    strand.toneRate = 1.15;
    strand.glow = 1.5;
    strand.glowAt = 0.86;
    strand.held = false;
    const size = (mine ? 17 : 11) * it.space.measure;
    strand.release((q) => size * Math.sin(q * Math.PI * 3));
    it.sound.ship(strand, mine);
    answer(it, strand, mine ? 5 : 1.9, mine ? 1 : 0.62);
    it.waves.push(
      wave(strand, {
        reach: mine ? 1 : 0.55,
        seconds: mine ? 1.5 : 1,
        power: mine ? 2.6 : 1.1,
        shipped: true,
      }),
    );
    if (mine) chord(it, strand);
    it.sayBeside(work.title, strand, { shipped: true, seconds: mine ? 3.6 : 2.6 });
  });
  it.after(1.5, () => {
    strand.settling = { into, from: strand.offset, t: new Spring(0, 0.42) };
    strand.settling.t.target = 1;
    strand.opacityTarget = 0;
    strand.fadeRate = 0.9;
    it.keep(into, work);
    it.moved = true;
  });
  it.after(3.6, () => remove(it, strand));
}

const wave = (
  strand: Strand,
  more: { reach: number; seconds: number; power: number; shipped?: boolean },
) => ({ angle: strand.angle, elapsed: 0, shipped: false, ...more });

/** Sympathetic resonance: the neighbours answer faintly, the nearest first. */
function answer(it: Instrument, from: Strand, size: number, reach: number): void {
  if (it.space.still) return;
  for (const strand of it.all()) {
    const away = around(strand, from);
    if (strand === from || strand.kind === "voice" || away > reach) continue;
    const heard = size * (1 - away / (reach + 0.02)) ** 1.4;
    if (heard < 0.12) continue;
    it.after(away * NEIGHBOUR_DELAY, () => {
      strand.hum = Math.max(strand.hum, strand.kind === "resting" ? heard : heard * 0.7);
    });
  }
}
/** What you asked for yourself has shipped: every string that is free joins in. */
function chord(it: Instrument, from: Strand): void {
  for (const strand of it.working.values())
    it.after(0.12 + around(strand, from) * 1.1, () => {
      if (strand.broken || strand.bend.target || strand.arriving || strand.awake) return;
      strand.glow = Math.max(strand.glow, 0.55);
      strand.tone.bright = 0.8;
      strand.pluck(strand.bridge + (1 - strand.bridge) * 0.3, it.swingFor(strand, 0.22));
    });
}

/** A flat hand on all of them: motion, light and sound are cut in a tenth of a second. */
export function stop(it: Instrument): void {
  it.sync();
  for (const strand of it.all()) {
    if (strand.awake) strand.damping = 60;
    strand.hum = 0;
    strand.glow = 0;
    strand.toneRate = 16;
    if (strand.kind === "voice") continue;
    strand.slack.tune(0.8, 1);
    strand.slack.target = 1;
  }
  it.scouts.reset();
  it.lit.tune(2.2);
  it.lit.target = STOPPED_LIGHT;
  it.sound.damp();
}
/** The tension comes back. */
export function resume(it: Instrument): void {
  it.sync();
  for (const strand of it.all()) {
    strand.slack.tune(1.43, 0.42);
    if (strand.kind === "resting") strand.slack.target = 0;
    strand.toneRate = 3;
    if (strand.kind === "resting" && !it.space.still) strand.hum = 0.5;
  }
  it.lit.tune(0.54);
  it.lit.target = 1;
  it.sound.resume([...it.working.values()].filter((s) => s.slack.target === 0));
}

/** Words arrive from whoever you talk to: their string is touched, as lightly as they speak. */
export function speak(it: Instrument, letters: number): void {
  const { voice } = it;
  voice.glow = Math.min(0.5, voice.glow + 0.16);
  const size = Math.min(2.4, 0.7 + letters * 0.16);
  voice.pluck(0.5 + 0.22 * Math.sin(it.time * 2.1), size, 0.05);
}
