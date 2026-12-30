import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  MeshBasicMaterial,
  type Object3D,
  PlaneGeometry,
  SRGBColorSpace,
} from "three";
import type { Rgb } from "@/lib/oklch";
import type { SceneAgent } from "../scene/agents";
import { BOOTH, type WorkshopLayout } from "../scene/layout";
import type { LookoutLayout } from "../scene/lookout";
import type { Scene } from "../scene/scene-model";
import { type StationId, stationOf } from "../scene/stations";
import { HOUSING } from "./architecture";
import { at, canvasOf, Kit, Pool } from "./kit";
import type { FloorPalette } from "./palette";

/**
 * The stations' own lamps (#476), and what they say: a station is lit warm while an agent works
 * there, half lit while its agents only wait, and on a cool, low standby when nobody is there. So
 * the overview shows at a glance where the factory is busy. Each lamp is a glowing bar under the
 * wall's beam, a wash down the wall and a pool on the floor: painted light added over the
 * surfaces, which costs three draw calls a storey however many stations there are. Levels ease
 * over about half a second, and `settling` keeps frames coming until they have.
 */

/** A lamp: along the back wall at x, `w` wide, over a floor area `d` deep. */
export interface LampSpot {
  id: string;
  x: number;
  w: number;
  d: number;
  /** The floor's height under it. */
  y: number;
}

/** How bright a lamp is: standby, agents there who all wait, and somebody working. */
const LEVEL = { standby: 0, waiting: 0.5, working: 1 } as const;
const EASE_PER_S = 5;

const busy = (a: SceneAgent) => a.status === "working" || a.status === "thinking";

const levelOf = (agents: readonly SceneAgent[]): number =>
  agents.some(busy) ? LEVEL.working : agents.length > 0 ? LEVEL.waiting : LEVEL.standby;

/** The Workshop's lamps: one per station and one in the PM's booth. */
export function workshopLamps(layout: WorkshopLayout): LampSpot[] {
  const { booth, bounds, zones } = layout;
  const depth = bounds.z1 - bounds.z0;
  return [
    ...zones.map((z) => ({
      id: z.station ?? z.id,
      x: (z.x0 + z.x1) / 2,
      w: (z.x1 - z.x0) * 0.72,
      d: depth * 0.86,
      y: 0,
    })),
    { id: "pm", x: (booth.x0 + booth.x1) / 2, w: 1.5, d: booth.z1 - booth.z0, y: BOOTH.h },
  ];
}

/** The Lookout's lamps, spread along its wall. */
export function lookoutLamps(l: LookoutLayout): LampSpot[] {
  const { x0, x1, z0, z1 } = l.bounds;
  const n = Math.max(2, Math.round((x1 - x0) / 3));
  const pitch = (x1 - x0) / n;
  return Array.from({ length: n }, (_, i) => ({
    id: `lookout:${i}`,
    x: x0 + (i + 0.5) * pitch,
    w: pitch * 0.62,
    d: z1 - z0,
    y: 0,
  }));
}

/** Each lamp's level for a scene, by the lamp's id. */
export function lampLevels(scene: Scene, lookout: LookoutLayout | null): Map<string, number> {
  const out = new Map<string, number>();
  const at = new Map<StationId, SceneAgent[]>();
  for (const a of scene.agents) at.set(stationOf(a), [...(at.get(stationOf(a)) ?? []), a]);
  for (const [station, agents] of at) out.set(station, levelOf(agents));
  // Intake has no agents: its lamp is on while tickets wait there.
  out.set("intake", scene.tickets.ids.length > 0 ? LEVEL.waiting : LEVEL.standby);
  if (lookout) {
    // A bay of the Lookout is lit by who works under its lamp: pods along the wall, the scout.
    for (const spot of lookoutLamps(lookout)) {
      const near = (x: number) => Math.abs(x - spot.x) <= spot.w / 0.62 / 2 + 0.01;
      const agents = scene.agents.filter((a) =>
        a.role === "scout"
          ? near(lookout.scout.x)
          : a.role === "area" &&
            lookout.pods.some((pod) => pod.area === a.area && near(pod.stand.x)),
      );
      out.set(spot.id, levelOf(agents));
    }
  }
  return out;
}

/** A soft oval of light, or (`wash`) light falling down a wall from its top edge. */
export function glowCanvas(wash: boolean): HTMLCanvasElement {
  const n = 128;
  const canvas = canvasOf(n, n);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  const image = ctx.createImageData(n, n);
  const smooth = (v: number) => {
    const x = Math.min(1, Math.max(0, v));
    return x * x * (3 - 2 * x);
  };
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const u = ((i + 0.5) / n) * 2 - 1;
      const v = (j + 0.5) / n;
      const side = smooth((1 - Math.abs(u)) / 0.55);
      const k = wash
        ? side * (1 - v) ** 1.7 * smooth(v / 0.04)
        : // On the floor it starts at the wall and is brightest a third of the way out.
          side * smooth(v / 0.3) * smooth((1 - v) / 0.7);
      const at = (j * n + i) * 4;
      image.data.fill(255, at, at + 3);
      image.data[at + 3] = Math.round(k * 255);
    }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export class StationLights {
  private readonly kit = new Kit();
  private readonly pools: { bar: Pool; wash: Pool; floor: Pool };
  private spots: readonly LampSpot[] = [];
  private wall = { z: 0, h: 1 };
  private goals = new Map<string, number>();
  private now = new Map<string, number>();
  private last = 0;
  /** What was drawn last, so lamps that stay as they are cost nothing. */
  private drawn: { p: FloorPalette; dim: number } | null = null;
  settling = false;

  constructor(parent: Object3D) {
    const glow = (wash: boolean) => {
      const map = this.kit.own(new CanvasTexture(glowCanvas(wash)));
      map.colorSpace = SRGBColorSpace;
      return this.kit.own(
        new MeshBasicMaterial({
          map,
          transparent: true,
          blending: AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        }),
      );
    };
    const flat = this.kit.own(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const upright = this.kit.own(new PlaneGeometry(1, 1));
    this.pools = {
      bar: new Pool(
        parent,
        this.kit.own(new BoxGeometry(1, 1, 1)),
        this.kit.own(new MeshBasicMaterial({ toneMapped: false })),
        { colours: true },
      ),
      wash: new Pool(parent, upright, glow(true), { colours: true, order: 1 }),
      floor: new Pool(parent, flat, glow(false), { colours: true, order: 1 }),
    };
  }

  /** Where the lamps hang: along the wall at `z`, `h` high. */
  place(spots: readonly LampSpot[], wall: { z: number; h: number }): void {
    this.spots = spots;
    this.wall = wall;
    this.drawn = null;
  }

  /** The levels to ease to. Lamps seen for the first time start there. */
  aim(levels: ReadonlyMap<string, number>): void {
    for (const s of this.spots) {
      const goal = levels.get(s.id) ?? LEVEL.standby;
      this.goals.set(s.id, goal);
      if (!this.now.has(s.id)) this.now.set(s.id, goal);
    }
  }

  /** Draws the lamps at `t`, all of them scaled by `dim` (a storey aside, a stopped factory). */
  draw(t: number, p: FloorPalette, dim: number, reduced: boolean): void {
    const ease = reduced
      ? 1
      : 1 - Math.exp(-EASE_PER_S * Math.min(0.1, Math.max(0, t - this.last)));
    this.last = t;
    if (!this.settling && this.drawn?.p === p && this.drawn.dim === dim) return;
    this.drawn = { p, dim };
    this.settling = false;
    const { bar, wash, floor } = this.pools;
    for (const pool of [bar, wash, floor]) pool.begin();
    const strength = p.dark ? { wash: 0.5, floor: 0.4 } : { wash: 0.2, floor: 0.16 };
    for (const s of this.spots) {
      const goal = this.goals.get(s.id) ?? 0;
      let k = this.now.get(s.id) ?? goal;
      k += (goal - k) * ease;
      if (Math.abs(goal - k) < 0.004) k = goal;
      else this.settling = true;
      this.now.set(s.id, k);
      const colour = mix(p.glow.standby, p.glow.warm, Math.min(1, k * 1.6));
      const glow = (0.16 + 0.84 * k) * dim;
      const top = this.wall.h - HOUSING.drop - HOUSING.h / 2;
      const z = this.wall.z;
      bar.push(
        at(s.x, top + 0.028, z + HOUSING.out + HOUSING.d / 2, 0, [s.w, 0.034, 0.02]),
        scale(colour, (0.42 + 0.58 * k) * dim),
      );
      wash.push(
        at(s.x, s.y + (top - s.y) / 2, z + 0.03, 0, [s.w * 1.5, top - s.y, 1]),
        scale(colour, strength.wash * glow),
      );
      floor.push(
        at(s.x, s.y + 0.008, z + s.d / 2, 0, [s.w * 1.75, 1, s.d]),
        scale(colour, strength.floor * glow),
      );
    }
    for (const pool of [bar, wash, floor]) pool.end();
  }

  /** How strongly the lamp nearest to x shines there, 0 to 1, to light the crew alike. */
  at(x: number): number {
    let best = 0;
    for (const s of this.spots) {
      const near = 1 - Math.abs(x - s.x) / (s.w * 0.95);
      if (near > 0) best = Math.max(best, (this.now.get(s.id) ?? 0) * Math.min(1, near * 2));
    }
    return best;
  }

  dispose(): void {
    for (const pool of Object.values(this.pools)) pool.dispose();
    this.kit.dispose();
  }
}

const scale = ([r, g, b]: Rgb, k: number): Rgb => [r * k, g * k, b * k];
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];
