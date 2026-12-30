import type { DenWork } from "../../model/engine";
import { clamp, lerp, lerp3, type Point, Spring, shortTurn, type Vec3 } from "./math";
import { EXPOSURES } from "./shaders";
import { type Line, NODES, type Space } from "./space";

/** Steps of the wave equation a second. */
const RATE = 6000;
/** Every how many steps the shape is kept for the exposure: about 1/22 s in all, what an eye keeps. */
const KEEP_EVERY = 17;
const TENSION = 0.88;
/** Losses to the air (all tones alike) and inside the wire (high tones first). */
const AIR = 0.00027;
const BENDING = 0.045;
/** Below this many pixels nobody sees it move. */
const ASLEEP = 0.07;

/** `work`: a piece of work. `resting`: part of the instrument itself. `voice`: the line you write on. */
export type StrandKind = "work" | "resting" | "voice";
export const TONES = ["working", "asking", "shipped", "failed", "bright"] as const;
export type Tone = (typeof TONES)[number];
export type Tones = Record<Tone, number>;

/** Where a string that needs you comes to: its place on the rim and the point it is drawn to. */
export interface Reach extends Point {
  angle: number;
  offset: number;
  /** Where along the string it is held. */
  along: number;
}
/** Where the loose end of a broken string comes to rest, and which way the wire curls. */
export interface LooseEnd extends Point {
  hand: number;
  belly: number;
}
interface Grip {
  node: number;
  pull: number;
  /** Seconds it takes to draw the string aside before letting go; null: held until `letGo`. */
  seconds: number | null;
  elapsed: number;
}
/** Seconds that light takes from the bead to main. */
export const BREATH_SECONDS = 2.4;
const none = (): Tones => ({ working: 0, asking: 0, shipped: 0, failed: 0, bright: 0 });

/** Rows of the texture that moving strings are drawn from: only so many can swing at once. */
export class Rows {
  private free: number[];
  constructor(count: number) {
    this.free = Array.from({ length: count }, (_, i) => count - 1 - i);
  }
  take(): number {
    return this.free.pop() ?? -1;
  }
  give(row: number): void {
    if (row >= 0) this.free.push(row);
  }
}

/** How far the round of a finger reaches along the string, as a share of the arm. */
const ROUND = 0.3;
/** How often a corner is evened out when a held string is let go. */
const SOFTER = 60;
/**
 * The height of a plucked string from where it is held (0) to the finger (1). Two straight arms
 * would meet in a corner, and that would run along the string for all to see; wire is too stiff
 * for that, and a finger too round.
 */
const arm = (share: number): number => {
  const away = 1 - share;
  return 1 - (Math.hypot(away, ROUND) - ROUND) / (Math.hypot(1, ROUND) - ROUND);
};

/**
 * One string. At rest it is a line and costs nothing. When something touches it, the damped wave
 * equation is solved along its length until it lies still again:
 *   u'' = c² u_xx - 2a u' + 2b u'_xx
 * held at both ends and at the bridge, which stands where the work has got to.
 */
export class Strand {
  work: DenWork | null = null;
  line: Line = { near: [0, 0, 0], far: [0, 0, 0] };
  normal: Vec3 = [1, 0, 0];
  offset = 0;
  depth = 0;
  width = 1.5;

  /** How far the work has come: the bridge, as a share of what is visible. */
  readonly place = new Spring(0.08, 0.75);
  /** The same as a share of its real length. */
  bridge = 0;
  /** Whether the string rests on its bridge: not while it swings in its whole length. */
  held = true;
  readonly slack = new Spring(0, 1.6, 0.6);
  readonly reveal = new Spring(1, 0.8);

  /** Walking round the rim, and the place it goes home to. */
  readonly toAngle: Spring;
  readonly toOffset: Spring;
  home: { angle: number; offset: number };
  /** The place it was given on the rim; its home is the nearest one that is clear of the words. */
  readonly seat: number;
  walking = false;

  /** Drawn towards the words, 0..1, to the point (`pointX`, `pointY`) at `reach.along`. */
  readonly bend = new Spring(0, 0.7, 0.86);
  readonly pointX = new Spring(0, 1.1);
  readonly pointY = new Spring(0, 1.1);
  reach: Reach | null = null;
  bendAt = 0.5;
  bendBy: Vec3 = [0, 0, 0];
  asking = false;
  askedAt = 0;

  /** Set while it is broken: when, where, and when it began to be mended. */
  broken: { at: number; along: number; mending: number | null } | null = null;
  looseEnd: LooseEnd | null = null;

  /** On its way from somewhere else to its place. */
  arriving: { line: Line; t: Spring; holding: boolean } | null = null;
  /** On its way to become one of the instrument's resting strings. */
  settling: { into: Strand; from: number; t: Spring } | null = null;

  readonly tone = none();
  readonly toneTarget = none();
  toneRate = 5;
  shine = 1;
  shineTarget = 1;
  opacity = 1;
  opacityTarget = 1;
  bead = 0;
  beadTarget = 0;
  fadeRate = 5;
  /** Lit by what just happened on it; fades by itself. */
  glow = 0;
  glowAt = 0.5;
  /** Seconds into the light that runs along it while its agent works; null between two of them. */
  breath: number | null = null;
  /** When its agent last did something, on the page's own clock. */
  playedAt = Number.NEGATIVE_INFINITY;
  /** Answering another string: too fine to be solved, drawn as a blur of this many pixels. */
  hum = 0;

  /** Which way it swings; its own normal unless it was let go from a bend. */
  swing: Vec3 | null = null;
  awake = false;
  row = -1;
  /** Extra damping while a hand lies on it, per second. */
  damping = 0;
  /** Plucks go to alternate sides. */
  private side = 1;
  private now = new Float32Array(0);
  private before = new Float32Array(0);
  private next = new Float32Array(0);
  private exposure = new Float32Array(0);
  private head = 0;
  private ticks = 0;
  private owed = 0;
  private grip: Grip | null = null;

  /** Where its bead was drawn last. */
  beadX = 0;
  beadY = 0;

  constructor(
    readonly kind: StrandKind,
    public angle: number,
    private readonly space: Space,
    private readonly rows: Rows,
  ) {
    this.toAngle = new Spring(angle, 0.66);
    this.toOffset = new Spring(0, 0.66);
    this.home = { angle, offset: 0 };
    this.seat = angle;
  }

  /** Where it runs now: its own place, or on its way there. */
  layOut(): void {
    if (this.kind !== "voice") {
      const { near, far, normal } = this.space.layOut(this);
      this.line = { near, far };
      this.normal = normal;
    }
    if (this.arriving) {
      const { line, t } = this.arriving;
      this.line = {
        near: lerp3(line.near, this.line.near, t.value),
        far: lerp3(line.far, this.line.far, t.value),
      };
    }
    if (this.kind === "work") this.bridge = this.space.along(this.line, this.place.value);
  }

  /** Walks round the rim to another place, the short way; `now`: is already there. */
  walk(angle: number, offset: number, now = false): void {
    this.toAngle.target = this.toAngle.value + shortTurn(angle - this.toAngle.value);
    this.toOffset.target = offset;
    if (!now) return;
    this.toAngle.jump(this.toAngle.target);
    this.toOffset.jump(offset);
    this.angle = this.toAngle.value;
    this.offset = offset;
  }
  walkHome(): void {
    this.walk(this.home.angle, this.home.offset);
  }

  private wake(): void {
    this.awake = true;
    this.damping = 0;
    if (this.row < 0) this.row = this.rows.take();
    if (this.now.length) return;
    this.now = new Float32Array(NODES);
    this.before = new Float32Array(NODES);
    this.next = new Float32Array(NODES);
    this.exposure = new Float32Array(NODES * EXPOSURES);
  }
  /** Lies still at once and gives its row back. */
  rest(): void {
    this.awake = false;
    this.grip = null;
    this.swing = null;
    this.owed = 0;
    this.damping = 0;
    this.now.fill(0);
    this.before.fill(0);
    this.exposure.fill(0);
    this.rows.give(this.row);
    this.row = -1;
  }

  private nodeAt = (along: number) => Math.round(clamp(along, 0.02, 0.98) * (NODES - 1));
  /** Draws the string aside by `pixels` for a moment, then lets go; each time to the other side. */
  pluck(along: number, pixels: number, seconds = 0.06): void {
    this.side = -this.side;
    this.strike(along, pixels * this.side, seconds);
  }
  /** The same to a side of the caller's choice. */
  strike(along: number, pixels: number, seconds = 0.03): void {
    if (this.space.still) return;
    this.wake();
    this.grip = { node: this.nodeAt(along), pull: pixels, seconds, elapsed: 0 };
  }
  /** A finger that stays on it: the string follows until `letGo`. */
  hold(along: number, pixels: number): void {
    if (this.space.still) return;
    this.wake();
    this.grip = { node: this.nodeAt(along), pull: pixels, seconds: null, elapsed: 0 };
  }
  letGo(): void {
    this.grip = null;
  }
  /** Starts from a shape, at rest: how a held bend is let go. */
  release(shape: (along: number) => number, swing: Vec3 | null = null): void {
    if (this.space.still) return;
    this.wake();
    this.grip = null;
    this.swing = swing;
    const { now, before } = this;
    for (let i = 0; i < NODES; i++) now[i] = shape(i / (NODES - 1));
    // It was held in one point: the corner there gives way first.
    for (let pass = 0; pass < SOFTER; pass++) {
      before.set(now);
      for (let i = 1; i < NODES - 1; i++)
        now[i] =
          ((before[i - 1] as number) + 2 * (before[i] as number) + (before[i + 1] as number)) / 4;
    }
    before.set(now);
  }

  /** Moves on by `seconds`. False when nothing about it changes any more. */
  step(seconds: number): boolean {
    const springs = [this.place, this.bend, this.slack, this.reveal];
    const travel = [this.toAngle, this.toOffset, this.pointX, this.pointY];
    if (this.space.still) for (const s of [...springs, ...travel]) s.jump(s.target);
    let busy = this.fade(seconds);
    if (this.arriving) {
      if (!this.arriving.holding && !this.arriving.t.step(seconds)) this.arriving = null;
      busy = true;
    }
    if (this.kind === "work" && !this.settling) {
      this.walking = false;
      for (const s of travel) if (s.step(seconds)) this.walking = true;
      this.angle = this.toAngle.value;
      this.offset = this.toOffset.value;
      busy ||= this.walking;
    }
    for (const s of springs) if (s.step(seconds)) busy = true;
    if (this.awake) {
      this.vibrate(seconds);
      busy = true;
    }
    return busy;
  }

  /** Colours, light and opacity approach where they should be. */
  private fade(seconds: number): boolean {
    let busy = false;
    const approach = (value: number, target: number, share: number) => {
      if (Math.abs(target - value) <= 0.004) return target;
      busy = true;
      return value + (target - value) * share;
    };
    const share = 1 - Math.exp(-seconds * this.toneRate);
    for (const tone of TONES)
      this.tone[tone] = approach(this.tone[tone], this.toneTarget[tone], share);
    const slow = 1 - Math.exp(-seconds * this.fadeRate);
    this.shine = approach(this.shine, this.shineTarget, slow);
    this.opacity = approach(this.opacity, this.opacityTarget, slow);
    this.bead = approach(this.bead, this.held ? this.beadTarget : 0, slow);
    this.hum = this.hum > 0.01 ? this.hum * Math.exp(-seconds * 2.6) : 0;
    this.glow = this.glow > 0.01 ? this.glow * Math.exp(-seconds * 2.1) : 0;
    if (this.breath !== null) {
      this.breath += seconds;
      if (this.breath > BREATH_SECONDS || !this.toneTarget.working) this.breath = null;
      busy = true;
    }
    return busy || this.hum > 0 || this.glow > 0;
  }

  private vibrate(seconds: number): void {
    this.owed = Math.min(this.owed + seconds * RATE, RATE / 24);
    const last = NODES - 1;
    const bridge = this.kind === "work" && this.held ? Math.round(this.bridge * last) : -1;
    const kept = this.damping ? Math.exp(-this.damping / RATE) : 1;
    for (; this.owed >= 1; this.owed--) {
      this.advance(kept);
      const { next } = this;
      next[0] = 0;
      next[last] = 0;
      if (bridge > 0 && bridge < last) next[bridge] = 0;
      const released = this.applyGrip(bridge, last);
      this.next = this.before;
      this.before = this.now;
      this.now = next;
      if (kept < 1)
        for (let i = 1; i < last; i++) this.before[i] = (this.before[i] as number) * kept;
      // Let go: it starts from the shape the finger gave it, at rest.
      if (released) this.before.set(this.now);
      if (++this.ticks % KEEP_EVERY === 0) this.expose();
    }
    let highest = 0;
    for (let i = 0; i < this.exposure.length; i += 3)
      highest = Math.max(highest, Math.abs(this.exposure[i] as number));
    if (highest < ASLEEP && !this.grip) this.rest();
  }

  /** One step of the wave equation into `next`. */
  private advance(kept: number): void {
    const { now: u, before: v, next } = this;
    const middle = 2 * (1 - TENSION);
    const scale = kept / (1 + AIR);
    for (let i = 1; i < NODES - 1; i++) {
      const left = u[i - 1] as number;
      const right = u[i + 1] as number;
      const here = u[i] as number;
      const curve = left + right - 2 * here;
      const past = v[i] as number;
      const pastCurve = (v[i - 1] as number) + (v[i + 1] as number) - 2 * past;
      next[i] =
        (middle * here +
          TENSION * (left + right) -
          (1 - AIR) * past +
          BENDING * (curve - pastCurve)) *
        scale;
    }
  }

  /** A finger on the string, and an arm to whatever holds it on both sides. True when it let go. */
  private applyGrip(bridge: number, last: number): boolean {
    const { grip, next } = this;
    if (!grip) return false;
    let pull = grip.pull;
    if (grip.seconds !== null) {
      grip.elapsed += 1 / RATE;
      const drawn = clamp(grip.elapsed / grip.seconds);
      if (drawn >= 1) {
        this.grip = null;
        return true;
      }
      pull *= drawn * drawn;
    }
    const { node } = grip;
    const from = bridge > 0 && bridge < node ? bridge : 0;
    const to = bridge > node ? bridge : last;
    if (node <= from || node >= to) return false;
    for (let i = from + 1; i < node; i++)
      next[i] = lerp(next[i] as number, pull * arm((i - from) / (node - from)), 0.12);
    for (let i = node + 1; i < to; i++)
      next[i] = lerp(next[i] as number, pull * arm((to - i) / (to - node)), 0.12);
    next[node] = pull;
    return false;
  }

  private expose(): void {
    this.exposure.set(this.now, this.head * NODES);
    this.head = (this.head + 1) % EXPOSURES;
  }
  /** The shapes of the last exposure in the order they happened. */
  exposed(into: Float32Array): Float32Array {
    for (let i = 0; i < EXPOSURES; i++) {
      const row = (this.head + i) % EXPOSURES;
      into.set(this.exposure.subarray(row * NODES, (row + 1) * NODES), i * NODES);
    }
    return into;
  }
}
