import {
  type BufferGeometry,
  Group,
  type Material,
  Matrix4,
  MeshStandardMaterial,
  type Quaternion,
  Vector3,
} from "three";
import { providerHue, providerTone, type Tone } from "@/components/common/provider-logos";
import { oklchToSrgb, type Rgb } from "@/lib/oklch";
import { BodyMotion } from "./body-motion";
import { drawExtras, drawGlows, type Painter } from "./crew-extras";
import { crewGeometry, EYE_Y, FIGURE_SCALE, type Part } from "./crew-geometry";
import { crewMaterials } from "./crew-materials";
import { type AccentColour, HELD, WORN } from "./crew-outfits";
import {
  BLINK_OPEN,
  blendPose,
  type FigurePose,
  type FigureStatus,
  POSE_EASE_S,
  poseAt,
  seeded,
  type Vec3,
} from "./figure-look";
import type { FigureFrame } from "./frames";
import { Kit, Pool } from "./kit";
import type { FloorPalette } from "./palette";
import { badgeCanvas } from "./textures";

/**
 * Floor mode's crew (#420, #476): every agent is the same small figure, toned by its provider,
 * dressed by its role, with a little seeded variation in size, shade and head tilt so each stays
 * recognisable. Its status shows on the figure itself: the light on its tip, its mouth and its
 * pose (see `figure-look.ts`). Every part is one instanced mesh refilled each frame, so the crew
 * costs the same few draw calls however many agents there are.
 */

/** Agents without a session yet: a dark, unpainted clay, so nobody takes them for a provider's. */
const NO_PROVIDER: Tone = { l: 0.58, c: 0.014, h: 262 };
/** A tip that's off: dull glass. */
const TIP_OFF = oklchToSrgb(0.5, 0.01, 260);

const toneRgb = (t: Tone, dl = 0): Rgb => oklchToSrgb(Math.min(1, Math.max(0, t.l + dl)), t.c, t.h);
/** A tone under its station's lamp: a little warmer and brighter where the lamp is on. */
const lamplit = ([r, g, b]: Rgb, k: number): Rgb => [
  r * (0.86 + 0.16 * k),
  g * (0.88 + 0.12 * k),
  b * (0.95 + 0.02 * k),
];
const mixRgb = (a: Rgb, b: Rgb, k: number): Rgb => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];

/** A figure's body and feet: its provider's tone, a shade of its own. */
function tonesOf(providerId: string | null, seed: string): { tone: Rgb; feet: Rgb } {
  const tone = providerId ? providerTone(providerId) : NO_PROVIDER;
  const dl = (seeded(seed, 3) - 0.5) * 0.08;
  return { tone: toneRgb(tone, dl), feet: toneRgb(tone, dl - 0.12) };
}

/** What the crew remembers per figure between frames. */
interface Memory {
  status: FigureStatus;
  /** When the status began, on the stage's clock; minus infinity for the first scene's. */
  since: number;
  selectedAt: number;
  /** The pose at the change, to ease from. */
  from: FigurePose | null;
  last: FigurePose | null;
  providerId: string | null;
  tone: Rgb;
  feet: Rgb;
  size: number;
  tilt: number;
  motion: BodyMotion;
}

export interface CrewFrame {
  /** Now, in seconds. */
  t: number;
  reduced: boolean;
  /** The factory is stopped: everyone stands still at their post. */
  still: boolean;
  selected: string | null;
  /** Crates riding out of the dock door. */
  crates: readonly { x: number; y: number; z: number; scale: number }[];
  /** The camera's turn, which glows face. */
  view: Quaternion;
  /** How strongly the station's lamp shines on a figure, 0 to 1. */
  lamp: (f: FigureFrame) => number;
}

export class Crew implements Painter {
  readonly group = new Group();
  private readonly kit = new Kit();
  private readonly geo = crewGeometry();
  private readonly pools = new Map<string, Pool>();
  private readonly badges = new Map<string, Material>();
  private readonly memory = new Map<string, Memory>();
  private readonly anchors = new Map<string, Vector3>();
  private primed = false;
  private palette: FloorPalette | null = null;
  readonly m = crewMaterials(this.kit);

  constructor() {
    for (const g of Object.values(this.geo)) this.kit.own(g as BufferGeometry);
  }

  /** The pool for a part in a material; made on first use. */
  pool(
    part: Part,
    material: Material,
    opts: { colours?: boolean; cast?: boolean; order?: number } = {},
    key: string = part,
  ): Pool {
    let p = this.pools.get(key);
    if (!p) {
      p = new Pool(this.group, this.geo[part], material, opts);
      this.pools.set(key, p);
    }
    return p;
  }

  setPalette(p: FloorPalette): void {
    this.palette = p;
    this.m.setPalette(p);
  }

  /** Marks `key` selected now: it hops. */
  select(key: string, t: number): void {
    const mem = this.memory.get(key);
    if (mem) mem.selectedAt = t;
  }

  /** Where a figure's feet are this frame (with its step aside and hop), for its tag and card. */
  anchor(key: string): Vector3 | undefined {
    return this.anchors.get(key);
  }

  private remember(f: FigureFrame, t: number): Memory {
    let mem = this.memory.get(f.key);
    const { seed, providerId } = f.agent;
    if (!mem) {
      mem = {
        motion: new BodyMotion(f, t),
        status: f.status,
        since: this.primed ? t : Number.NEGATIVE_INFINITY,
        selectedAt: Number.NEGATIVE_INFINITY,
        from: null,
        last: null,
        providerId,
        ...tonesOf(providerId, seed),
        size: FIGURE_SCALE * (0.96 + seeded(seed, 1) * 0.08),
        tilt: ((seeded(seed, 2) - 0.5) * 8 * Math.PI) / 180,
      };
      this.memory.set(f.key, mem);
    } else if (mem.status !== f.status) {
      mem.from = mem.last;
      mem.status = f.status;
      mem.since = t;
    }
    // Its next session may run on another provider.
    if (mem.providerId !== providerId)
      Object.assign(mem, { providerId, ...tonesOf(providerId, seed) });
    return mem;
  }

  /** Whether anything moves at `t`: loops while not reduced or stopped, and moments. */
  animating(frames: readonly FigureFrame[], ctx: Pick<CrewFrame, "reduced" | "still">): boolean {
    return frames.length > 0 && !ctx.reduced && !ctx.still;
  }

  /** Places every figure for this frame. */
  draw(frames: readonly FigureFrame[], ctx: CrewFrame): void {
    const p = this.palette;
    if (!p) return;
    for (const pool of this.pools.values()) pool.begin();
    this.anchors.clear();
    const keys = new Set<string>();
    const walkers = frames.filter((f) => f.stride !== null);
    for (const f of frames) {
      keys.add(f.key);
      this.figure(f, ctx, p, walkers);
    }
    for (const c of ctx.crates) {
      const s = 1.35 * c.scale;
      this.pool("crate", this.m.clay, { colours: true, cast: true }).push(
        new Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new Matrix4().makeScale(s, s, s)),
        p.wood,
      );
      // Off the belt it rides a cart.
      if (c.y < 0.25)
        this.pool("cart", this.m.clay, { colours: true, cast: true }).push(
          new Matrix4().makeTranslation(c.x, 0, c.z).multiply(new Matrix4().makeScale(s, 1, s)),
          p.steel,
        );
    }
    for (const pool of this.pools.values()) pool.end();
    for (const key of this.memory.keys()) if (!keys.has(key)) this.memory.delete(key);
    this.primed = true;
  }

  private figure(f: FigureFrame, ctx: CrewFrame, p: FloorPalette, walkers: FigureFrame[]): void {
    const { t } = ctx;
    const mem = this.remember(f, t);
    const still = ctx.still || ctx.reduced;
    // A celebration shows as a merge's hop and confetti, from when it began.
    const status = f.celebrateAt !== null ? "done" : f.status;
    const since = f.celebrateAt ?? mem.since;
    let pose = poseAt({
      status,
      seed: f.agent.seed,
      t,
      since,
      selectedAt: mem.selectedAt,
      still: ctx.still,
      reduced: ctx.reduced,
      desk: f.desk && f.stride === null,
    });
    if (mem.from && !still && t - mem.since < POSE_EASE_S)
      pose = blendPose(mem.from, pose, (t - mem.since) / POSE_EASE_S);
    pose = this.moving(f, pose, t);
    const { turn, stretch, reach } = mem.motion.step(
      f,
      pose,
      t,
      still,
      walkers,
      since,
      mem.selectedAt,
    );
    mem.last = pose;

    const s = mem.size;
    const width = s / Math.sqrt(stretch);
    const base = new Matrix4()
      .makeTranslation(f.x, f.y, f.z)
      .multiply(new Matrix4().makeRotationY(turn))
      .multiply(new Matrix4().makeTranslation(pose.step.x, 0, pose.step.z));
    this.anchors.set(f.key, new Vector3().setFromMatrixPosition(base));
    const lifted = base.clone().multiply(new Matrix4().makeTranslation(0, pose.lift, 0));
    const lower = lifted.clone().multiply(new Matrix4().makeScale(s, s, s));
    const upper = lifted
      .clone()
      .multiply(new Matrix4().makeRotationX(pose.lean))
      .multiply(new Matrix4().makeRotationZ(pose.roll + mem.tilt))
      .multiply(new Matrix4().makeTranslation(pose.shift, 0, 0))
      .multiply(new Matrix4().makeScale(width, s * pose.breath * stretch, width));
    const atLocal = (m: Matrix4, v: Vec3) =>
      m.clone().multiply(new Matrix4().makeTranslation(...v));

    if (ctx.selected === f.key && !f.ghost) this.pool("ring", this.m.ring, { order: 1 }).push(base);
    const shrink = Math.max(0.6, 1 - pose.lift * 2.5);
    this.pool("shadow", this.m.shadow).push(
      base.clone().multiply(new Matrix4().makeScale(s * shrink, 1, s * shrink)),
    );
    const lit = ctx.lamp(f);
    const tone = lamplit(mem.tone, lit);
    const feet = this.pool("foot", this.m.skin, { colours: true });
    pose.feet.forEach((lift, i) => {
      feet.push(
        atLocal(lower, [i === 0 ? -0.1 : 0.1, 0.035 + lift, 0.04 + (i === 0 ? -reach : reach)]),
        lamplit(mem.feet, lit),
      );
    });
    // The body's shadow speaks for its hands, feet and outfit, which it all but covers.
    this.pool("body", this.m.skin, { colours: true, cast: true }).push(upper, tone);
    const hands = this.pool("hand", this.m.skin, { colours: true });
    hands.push(atLocal(upper, pose.handL), tone);
    hands.push(atLocal(upper, pose.handR), tone);

    // The face: eyes squash toward their centre to blink; the catchlights hide meanwhile.
    const eyes = atLocal(upper, [0, EYE_Y + pose.eyes.up, 0])
      .multiply(new Matrix4().makeScale(1, pose.eyes.open, 1))
      .multiply(new Matrix4().makeTranslation(0, -EYE_Y, 0));
    this.pool("eyes", this.m.ink).push(eyes);
    this.pool("cheeks", this.m.clay, { colours: true }).push(
      upper,
      mixRgb(mem.tone, [1, 0.48, 0.42], 0.68),
    );
    if (pose.eyes.open > BLINK_OPEN) this.pool("catchlights", this.m.white).push(eyes);
    this.pool(`mouth:${pose.mouth}`, this.m.ink).push(upper);

    const glow = pose.tip.glow;
    this.pool("tip", this.m.tip, { colours: true }).push(
      upper,
      mixRgb(mixRgb(TIP_OFF, pose.tip.colour, 0.18), pose.tip.colour, glow),
    );
    const accent = p.accent[f.agent.role];
    this.pool("rim", this.m.clay, { colours: true }).push(upper, accent);
    const providerKey = f.agent.providerId ?? "";
    this.pool("badge", this.badge(providerKey, f.agent.provider), {}, `badge:${providerKey}`).push(
      upper,
    );

    const tint = (c: AccentColour) => (c === "accent" ? accent : c === "steel" ? p.steel : p.ink);
    for (const a of WORN[f.agent.role] ?? [])
      this.pool(a.part, this.m.clay, { colours: true }).push(upper, tint(a.colour));
    const inHand = atLocal(upper, pose.handR);
    if (!f.carry)
      for (const a of HELD[f.agent.role] ?? []) {
        this.pool(a.part, this.m.clay, { colours: true }).push(inHand, tint(a.colour));
        if (a.part === "magnifier") this.pool("lens", this.m.lens, { order: 2 }).push(inHand);
      }

    drawGlows(this, f, status, pose, base, upper, ctx);
    drawExtras(this, f, status, since, pose, upper, ctx, p);
  }

  /** Walking, carrying and stamping change the pose a figure's status gives it. */
  private moving(f: FigureFrame, pose: FigurePose, t: number): FigurePose {
    if (f.stride === null && !f.stamping && !f.carry) return pose;
    // A failed agent trudges, still slumped a little.
    const lean = f.status === "failed" ? pose.lean * 0.6 : 0;
    const out: FigurePose = { ...pose, step: { x: 0, z: 0 }, lean, roll: 0, shift: 0 };
    if (f.stride !== null) {
      // Feet alternate with a small lift; the body bobs twice a stride.
      const a = Math.sin(f.stride * Math.PI * 2);
      out.feet = [0.052 * Math.max(0, a), 0.052 * Math.max(0, -a)];
      out.lift = pose.lift + 0.025 * Math.abs(a);
      out.handL = [-0.215, 0.22, 0.04 - 0.085 * a];
      out.handR = [0.215, 0.22, 0.04 + 0.085 * a];
    }
    if (f.carry || f.stamping) {
      out.handL = [-0.13, 0.3, 0.22];
      out.handR = [0.13, 0.3, 0.22];
    }
    if (f.stamping) out.handR = [0.07, 0.4 + 0.05 * Math.abs(Math.sin(t * Math.PI * 3)), 0.3];
    return out;
  }

  private badge(providerId: string, name: string | null): Material {
    const cached = this.badges.get(providerId);
    if (cached) return cached;
    const map = this.kit.canvasTexture(
      badgeCanvas(providerId || null, name, providerHue(providerId)),
    );
    const material = this.kit.own(new MeshStandardMaterial({ map, roughness: 0.55 }));
    this.badges.set(providerId, material);
    return material;
  }

  dispose(): void {
    for (const pool of this.pools.values()) pool.dispose();
    this.pools.clear();
    this.group.clear();
    this.kit.dispose();
    this.badges.clear();
    this.memory.clear();
  }
}
