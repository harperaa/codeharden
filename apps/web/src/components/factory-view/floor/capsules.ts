import { Matrix4, MeshBasicMaterial, type Object3D, SphereGeometry } from "three";
import { type Kit, Pool } from "./kit";
import type { FloorPalette } from "./palette";

/**
 * The capsules that fall down the filing chute (#476): one for each issue the scout filed into
 * intake, and one now and then for as long as it is filing.
 */

/** A capsule takes this long to fall. */
const FALL_S = 1.1;
/** While the scout files, one drops this often. */
const EVERY_S = 1.6;
/** At most this many drop for one refresh of the data. */
const AT_ONCE = 4;

export class Capsules {
  private readonly pool: Pool;
  /** When each one started to fall. */
  private drops: number[] = [];
  private last = Number.NEGATIVE_INFINITY;

  constructor(parent: Object3D, kit: Kit) {
    this.pool = new Pool(
      parent,
      kit.own(new SphereGeometry(0.07, 12, 8).scale(1, 1.7, 1)),
      kit.own(new MeshBasicMaterial({ toneMapped: false })),
      { colours: true },
    );
  }

  /** Lets `n` go, one after another from `t`. */
  drop(n: number, t: number): void {
    for (let i = 0; i < Math.min(AT_ONCE, n); i++) this.drops.push(t + i * 0.3);
  }

  falling(t: number): boolean {
    return this.drops.some((s) => t < s + FALL_S);
  }

  /** Draws them at `t` in the chute (null: it isn't standing, so nothing shows). */
  draw(
    t: number,
    chute: { x: number; z: number; top: number; bottom: number } | null,
    filing: boolean,
    p: FloorPalette,
  ): void {
    if (filing && t - this.last >= EVERY_S) {
      this.last = t;
      this.drops.push(t);
    }
    this.drops = this.drops.filter((s) => t < s + FALL_S);
    this.pool.begin();
    if (chute)
      for (const s of this.drops) {
        const k = (t - s) / FALL_S;
        if (k < 0) continue;
        const y = chute.top - (chute.top - chute.bottom - 0.1) * k * k;
        this.pool.push(
          new Matrix4()
            .makeTranslation(chute.x, y, chute.z)
            .multiply(new Matrix4().makeRotationZ(k * 2)),
          p.lamp.amber,
        );
      }
    this.pool.end();
  }

  dispose(): void {
    this.pool.dispose();
  }
}
