import type { DenEngine, DenWork } from "../../model/engine";
import { hourAngle } from "./look";
import { clamp, FULL_TURN, Spring, shortTurn } from "./math";
import * as moments from "./moments";
import { MOVING, SAG } from "./renderer";
import { Scouts } from "./scout";
import type { Sound } from "./sound";
import { type Projected, pointAt, type Space } from "./space";
import { Rows, Strand, TONES } from "./strand";

/** How many strings the instrument itself has: at rest, or kept for what shipped today. */
const RESTING = 96;
const GOLDEN = 0.6180339887;
/** How deep the resting strings lie behind the working ones, in focal lengths. */
const RESTING_DEPTH = 0.24;
const RESTING_OFFSET = 40;
const QUIET_SHINE = 0.42;
/** Places on the rim that are remembered, also those of factories that aren't shown now. */
const MOST_PLACES = 400;
/** Milliseconds without a tool call after which a string is touched by itself while an agent works. */
const QUIET_MS = 8000;
/** With three projects each has its side: above, below right, below left. */
const THREE_SIDES = [-Math.PI / 2, Math.PI * 0.14, Math.PI * 0.86];

/** What a string says when something about its work becomes true: see `tag.ts`. */
export type SayBeside = (
  text: string,
  strand: Strand,
  options: { shipped?: boolean; seconds: number },
) => void;

/** Light that runs round the rim both ways from where something happened. */
interface Wave {
  angle: number;
  /** How far it gets, as a share of half the rim. */
  reach: number;
  seconds: number;
  power: number;
  shipped: boolean;
  elapsed: number;
}

/** All the strings, and the state they share. What happens to them is in `moments.ts`. */
export class Instrument {
  readonly resting: Strand[];
  readonly working = new Map<string, Strand>();
  readonly leaving = new Set<Strand>();
  /** The string of whoever you talk to: the line you write on. */
  readonly voice: Strand;
  readonly scouts: Scouts;
  waves: Wave[] = [];
  /** 1 with someone in the room (software factory), 0 in the empty hall (dark factory). */
  readonly someone = new Spring(0, 0.2);
  /** How much light there is: a stopped factory goes dark. */
  readonly lit = new Spring(1, 0.9);
  readonly speaking = new Spring(0, 0.8);
  /** Seconds of its own time. */
  time = 0;
  hour = 0;
  /** Set when any string has to be laid out again. */
  moved = true;
  sayBeside: SayBeside = () => {};
  private later: { at: number; run: () => void }[] = [];
  private seats = new Map<string, number>();
  /** Where each piece of work was on the rim, so that it is found there again. */
  private readonly places = new Map<string, number>();
  private readonly rows = new Rows(MOVING);

  constructor(
    readonly engine: DenEngine,
    readonly space: Space,
    readonly sound: Sound,
  ) {
    this.voice = this.strand("voice", 0);
    this.voice.width = 1.05;
    this.resting = Array.from({ length: RESTING }, (_, i) =>
      this.strand("resting", (i / RESTING) * FULL_TURN),
    );
    this.scouts = new Scouts(this);
  }

  private strand(kind: Strand["kind"], angle: number): Strand {
    return new Strand(kind, angle, this.space, this.rows);
  }

  *all(): Generator<Strand> {
    yield this.voice;
    yield* this.working.values();
    yield* this.leaving;
    yield* this.resting;
  }

  /** Runs something later in its own time, so that nothing outlives a reset. */
  after(seconds: number, run: () => void): void {
    this.later.push({ at: this.time + seconds, run });
  }

  /** The part of the rim that belongs to a project: its middle and how wide it is. */
  side(projectId: string): { middle: number; width: number } {
    const { projects } = this.engine.state;
    const count = Math.max(1, projects.length);
    const index = Math.max(
      0,
      projects.findIndex((p) => p.id === projectId),
    );
    if (count === 3) return { middle: THREE_SIDES[index] ?? 0, width: 1.72 };
    return {
      middle: -Math.PI / 2 + (index / count) * FULL_TURN,
      width: (FULL_TURN / count) * 0.84,
    };
  }

  /** The sides change with which factories are shown, and a place only means something among them. */
  private keyOf(work: DenWork): string {
    return [...this.engine.state.projects.map((p) => p.id), work.id].join(" ");
  }
  private remember(work: DenWork, angle: number): void {
    const key = this.keyOf(work);
    this.places.delete(key);
    this.places.set(key, angle);
    for (const oldest of this.places.keys()) {
      if (this.places.size <= MOST_PLACES) break;
      this.places.delete(oldest);
    }
  }

  /** A free place on its project's part of the rim, away from the other strings there. */
  private seat(work: DenWork): number {
    const before = this.places.get(this.keyOf(work));
    if (before !== undefined) return before;
    const { middle, width } = this.side(work.projectId);
    const found = work.source === "scout" ? this.scouts.angleOf(work.projectId) : undefined;
    const first = this.seats.get(work.projectId) ?? 0;
    let best = { angle: middle, score: Number.NEGATIVE_INFINITY, index: first };
    for (let index = first; index < first + 12; index++) {
      const angle = middle + ((((index + 1) * GOLDEN + 0.13) % 1) - 0.5) * width;
      let room = FULL_TURN;
      for (const other of this.working.values())
        room = Math.min(room, Math.abs(shortTurn(other.home.angle - angle)));
      // What the scout found appears where it found it.
      const score =
        found === undefined
          ? room - (index - first) * 0.02
          : Math.min(room, 0.12) * 4 - Math.abs(shortTurn(angle - found));
      if (score > best.score) best = { angle, score, index };
      if (found === undefined && room > 0.16) break;
    }
    this.seats.set(work.projectId, best.index + 1);
    return best.angle;
  }

  /** The resting string nearest to `angle` that keeps nothing yet. */
  freeRestingNear(angle: number): Strand {
    let best = this.resting[0] as Strand;
    let score = Number.POSITIVE_INFINITY;
    for (const strand of this.resting) {
      const away = Math.abs(shortTurn(strand.angle - angle)) + (strand.work ? 10 : 0);
      if (away < score) {
        score = away;
        best = strand;
      }
    }
    return best;
  }
  restingAt(angle: number): Strand {
    const index = Math.round((angle / FULL_TURN) * RESTING);
    return this.resting[((index % RESTING) + RESTING) % RESTING] as Strand;
  }
  /** What shipped stays: its resting string takes the light from now on. */
  keep(strand: Strand, work: DenWork): void {
    this.remember(work, strand.angle);
    strand.work = work;
    strand.shineTarget = 1;
    strand.width = 0.95;
  }

  add(work: DenWork): Strand {
    const angle = this.seat(work);
    this.remember(work, angle);
    const strand = this.strand("work", angle);
    strand.work = work;
    strand.width = 1.55;
    strand.place.jump(work.place);
    this.working.set(work.id, strand);
    this.tint(strand, work);
    this.moved = true;
    return strand;
  }

  /** The colours and light a string has because of how its work is. */
  tint(strand: Strand, work: DenWork): void {
    const { stopped, draining } = this.engine.state;
    const waiting = work.state === "waiting";
    strand.work = work;
    strand.toneTarget.working = work.state === "working" && !stopped ? 1 : 0;
    strand.toneTarget.asking = work.need ? 1 : 0;
    if (work.state !== "failed") strand.toneTarget.failed = 0;
    strand.shineTarget = waiting ? 0.62 : 1;
    strand.beadTarget = waiting ? 0.55 : 1;
    const idle = stopped || work.state === "halted" || (draining && waiting);
    strand.slack.target = idle ? 1 : 0;
  }
  /** Every string follows its work, whatever changed about it. */
  sync(): void {
    for (const [id, strand] of this.working) {
      const work = this.engine.work(id);
      if (work) this.tint(strand, work);
    }
    for (const strand of this.resting)
      if (strand.work) strand.work = this.engine.work(strand.work.id) ?? strand.work;
  }

  /**
   * Quietly puts right what no event told about (after a gap in the connection, for example).
   * `expected` is work whose arrival is being shown right now.
   */
  reconcile(expected: Set<string>): void {
    const { works } = this.engine.state;
    for (const work of works) {
      if (this.working.has(work.id) || expected.has(work.id)) continue;
      if (work.state === "done") {
        if (!this.resting.some((s) => s.work?.id === work.id)) this.keepToday(work);
      } else if (work.state !== "dropped") {
        const strand = this.add(work);
        strand.opacity = 0;
        this.showState(strand, work);
      }
    }
    for (const [id, strand] of this.working) {
      const work = this.engine.work(id);
      if (!work || strand.arriving) continue;
      if (work.state === "failed") {
        // Without a question it was answered just now, and is being tried again.
        if (work.need) moments.snap(this, work, true);
      } else if (work.need && !strand.asking) moments.ask(this, work);
      else if (!work.need && (strand.asking || (strand.broken && !strand.broken.mending)))
        moments.settle(this, work);
    }
    const live = new Set(works.filter((w) => w.state !== "done").map((w) => w.id));
    for (const [id, strand] of this.working) if (!live.has(id)) moments.leave(this, strand, id, 2);
  }
  private keepToday(work: DenWork): Strand {
    const { middle, width } = this.side(work.projectId);
    const before = this.places.get(this.keyOf(work));
    const strand = this.freeRestingNear(before ?? middle + (work.seed - 0.5) * width);
    this.keep(strand, work);
    return strand;
  }
  private showState(strand: Strand, work: DenWork): void {
    if (work.state === "failed") moments.snap(this, work, true);
    else if (work.need) moments.ask(this, work, true);
    strand.slack.jump(strand.slack.target);
  }

  /** Shows what is true now, without playing any of the past. */
  reset(): void {
    const { state } = this.engine;
    for (const strand of this.all()) if (strand.awake) strand.rest();
    this.working.clear();
    this.leaving.clear();
    this.later = [];
    this.waves = [];
    this.seats.clear();
    this.scouts.reset();
    for (const strand of this.resting) {
      strand.work = null;
      strand.offset = RESTING_OFFSET;
      strand.width = 0.7;
      strand.shine = QUIET_SHINE;
      strand.shineTarget = QUIET_SHINE;
      strand.hum = 0;
      strand.slack.jump(state.stopped ? 1 : 0);
    }
    const isNew = (work: DenWork) => (this.places.has(this.keyOf(work)) ? 0 : 1);
    const inOrder = [...state.works].sort(
      (a, b) => isNew(a) - isNew(b) || a.createdAt - b.createdAt,
    );
    for (const work of inOrder) {
      if (work.state === "dropped") continue;
      if (work.state === "done") {
        this.keepToday(work).shine = 1;
        continue;
      }
      const strand = this.add(work);
      this.showState(strand, work);
      for (const tone of TONES) strand.tone[tone] = strand.toneTarget[tone];
      strand.shine = strand.shineTarget;
      strand.bead = strand.beadTarget;
    }
    this.lit.jump(state.stopped ? moments.STOPPED_LIGHT : 1);
    this.someone.jump(state.factory === "software" ? 1 : 0);
    this.speaking.jump(0);
    this.hour = hourAngle(this.engine.now(), state.dayStart);
    this.moved = true;
  }

  /** Moves everything on. False when all is still. */
  tick(seconds: number): boolean {
    this.time += seconds;
    let busy = this.later.length > 0;
    const due = this.later.filter((entry) => entry.at <= this.time);
    if (due.length) {
      this.later = this.later.filter((entry) => entry.at > this.time);
      for (const entry of due) entry.run();
    }
    for (const strand of this.all()) {
      if (strand.settling) {
        const { into, from, t } = strand.settling;
        if (t.step(seconds)) busy = true;
        strand.offset = from + (into.offset - from) * t.value;
        strand.depth = into.depth * t.value;
        strand.width = 1.55 - 0.7 * t.value;
        this.moved = true;
      }
      const before = strand.place.value;
      if (strand.step(seconds)) busy = true;
      if (strand.arriving || strand.walking || before !== strand.place.value) this.moved = true;
      if (strand.broken && (strand.broken.mending !== null || this.time - strand.broken.at < 2.4))
        busy = true;
    }
    for (const wave of this.waves) wave.elapsed += seconds;
    if (this.waves.length) busy = true;
    this.waves = this.waves.filter((wave) => wave.elapsed < wave.seconds);
    for (const spring of [this.speaking, this.someone, this.lit])
      if (spring.step(seconds)) busy = true;
    return this.scouts.step(seconds) || busy;
  }

  /**
   * Agents are at work, and this says so while none of them does anything to be heard: a light
   * runs along each of their strings, and the one that was silent the longest is touched.
   * False when nobody is.
   */
  breathe(): boolean {
    let quietest: Strand | null = null;
    let isAny = false;
    for (const strand of this.working.values()) {
      if (!strand.toneTarget.working || strand.broken || strand.arriving) continue;
      isAny = true;
      strand.breath = -0.5 * (strand.work?.seed ?? 0);
      if (performance.now() - strand.playedAt < QUIET_MS) continue;
      if (!quietest || strand.playedAt < quietest.playedAt) quietest = strand;
    }
    if (quietest) {
      quietest.playedAt = performance.now();
      const rest = 1 - quietest.bridge;
      quietest.pluck(quietest.bridge + rest * 0.4, this.swingFor(quietest, 0.02));
    }
    return isAny;
  }

  layOut(): void {
    for (const strand of this.all()) {
      if (strand.kind === "resting") strand.depth = RESTING_DEPTH * this.space.focal;
      strand.layOut();
    }
    this.moved = false;
  }

  /** The strings that light the others up, brightest first. */
  brightest(count: number): Strand[] {
    const glowing = [...this.all()].filter((s) => s.glow > 0.02 && !s.broken);
    return glowing.sort((a, b) => b.glow - a.glow).slice(0, count);
  }

  /** Where the bead of a string is on screen: how far its work has come. */
  beadOf(strand: Strand): Projected {
    const bent = strand.bend.value;
    const along = bent > 0.001 ? strand.bendAt : strand.bridge;
    const at = pointAt(strand.line, along);
    for (let i = 0; i < 3; i++) at[i] = (at[i] as number) + (strand.bendBy[i] as number) * bent;
    at[1] += strand.slack.value * SAG * this.space.measure * 4 * along * (1 - along);
    return this.space.project(at);
  }

  /** How far a string is drawn aside for something this heavy (0..1): less, the less of it sounds. */
  swingFor(strand: Strand, weight: number): number {
    const sounding = clamp((1 - strand.bridge) / 0.5, 0.16, 1.3) ** 0.55;
    return (5 + 24 * weight) * this.space.measure * sounding;
  }
}
