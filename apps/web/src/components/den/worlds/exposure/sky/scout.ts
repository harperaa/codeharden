import type { Layout } from "./layout";
import type { LightList } from "./lights";
import { clamp, type Point, TAU } from "./math";
import type { Light } from "./palette";

interface Pass {
  from: Point;
  direction: Point;
  length: number;
}

interface Find {
  at: Point;
  since: number;
  /** Fades once the scout has left without filing it, 0..1. */
  gone: number;
}

/** How far from straight up each pass crosses, so it stays clear of the conversation. */
const TILTS = [-0.09, 0.07, -0.02, 0.11];

/**
 * The scout, only ever drawn while it is really looking: a satellite crossing the sky in a straight
 * line, the one thing up here that does not turn. What it finds glints and stays as a faint star.
 */
export class Scout {
  private looking = false;
  private visible = 0;
  private count = 0;
  private travelled = 0;
  private last = 0;
  private glint = Number.NEGATIVE_INFINITY;
  private at: Point | null = null;
  private pass: Pass | null = null;
  private finds: Find[] = [];

  look(looking: boolean): void {
    if (looking && !this.looking) {
      this.count++;
      this.pass = null;
    }
    this.looking = looking;
    this.last = performance.now();
  }

  /** It found something where it is now. */
  find(): void {
    if (!this.at) return;
    this.glint = performance.now();
    this.finds.push({ at: this.at, since: this.glint, gone: 0 });
  }

  /** The place of its oldest find, given over to the work it became. */
  take(): Point | null {
    const find = this.finds.shift();
    if (find) return find.at;
    return this.visible > 0.1 ? this.at : null;
  }

  clear(): void {
    this.looking = false;
    this.visible = 0;
    this.finds = [];
    this.at = null;
    this.pass = null;
  }

  /** Draws it and returns whether it still moves. `still`: reduced motion, a line without travel. */
  draw(layout: Layout, list: LightList, now: number, color: Light, still: boolean): boolean {
    if (!this.looking && this.visible <= 0.01 && this.finds.length === 0) {
      this.at = null;
      return false;
    }
    const seconds = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (!this.pass) {
      this.pass = this.newPass(layout);
      this.travelled = this.pass.length * 0.16;
    }
    if (still) {
      this.visible = this.looking ? 1 : 0;
      this.travelled = this.pass.length * 0.55;
    } else {
      this.visible = clamp(this.visible + seconds * (this.looking ? 2.5 : -1.1));
      this.travelled += seconds * layout.width * 0.085;
    }
    if (this.travelled > this.pass.length) {
      this.count++;
      this.pass = this.newPass(layout);
      this.travelled = 0;
    }
    this.at = along(this.pass, this.travelled);
    if (this.visible > 0.01) this.drawPass(this.pass, this.at, { layout, list, now, color });
    this.drawFinds(list, now, color, still ? 1 : seconds / 3);
    return !still && (this.looking || this.visible > 0.01 || this.finds.length > 0);
  }

  private drawPass(
    pass: Pass,
    at: Point,
    { layout, list, now, color }: { layout: Layout; list: LightList; now: number; color: Light },
  ): void {
    const glint = Math.exp(-(now - this.glint) / 260);
    const tail = along(pass, Math.max(0, this.travelled - layout.width * 0.34));
    list.streak(tail, at, color, 0.62 * this.visible, { size: 0.7, taper: 1.3 });
    list.point(at, color, this.visible * (1.7 + glint * 5), {
      size: 1.25 + glint * 1.5,
      halo: 0.07 + glint * 0.2,
      reach: 5 + glint * 7,
    });
  }

  private drawFinds(list: LightList, now: number, color: Light, fading: number): void {
    for (const find of this.finds) {
      if (!this.looking) find.gone += fading;
      const strength = 1.6 * clamp((now - find.since) / 400) * Math.max(0, 1 - find.gone);
      list.point(find.at, color, strength, { size: 1.2, halo: 0.08, reach: 5 });
    }
    this.finds = this.finds.filter((find) => find.gone < 1);
  }

  private newPass(layout: Layout): Pass {
    const angle = TAU * (0.5 + (TILTS[this.count % TILTS.length] ?? 0));
    const step = this.count % 3;
    const distance = layout.hub > 0 ? layout.hub + 34 + 38 * step : 40 + 26 * step;
    const outward: Point = [-Math.sin(angle), Math.cos(angle)];
    const direction: Point = [-outward[1], outward[0]];
    const half = Math.min(layout.width * 0.62, 900);
    return {
      from: [
        layout.poleX + outward[0] * distance - direction[0] * half,
        layout.poleY + outward[1] * distance - direction[1] * half,
      ],
      direction,
      length: half * 2,
    };
  }
}

const along = (pass: Pass, distance: number): Point => [
  pass.from[0] + pass.direction[0] * distance,
  pass.from[1] + pass.direction[1] * distance,
];
