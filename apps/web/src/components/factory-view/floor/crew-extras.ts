import { Euler, type Material, Matrix4, Vector3 } from "three";
import { oklchToSrgb, type Rgb } from "@/lib/oklch";
import { DESK, STAND_BEHIND } from "../scene/layout";
import { waitsOnPerson } from "../scene/storeys";
import type { CrewFrame } from "./crew";
import { type Part, TIP_Y } from "./crew-geometry";
import type { CrewMaterials } from "./crew-materials";
import { CONFETTI_S, confettiAt, smokeAt } from "./crew-moments";
import {
  beaconRing,
  blockedIcon,
  type FigurePose,
  type FigureStatus,
  phaseOf,
  tipColour,
  type Vec3,
} from "./figure-look";
import type { FigureFrame } from "./frames";
import { LID } from "./furniture";
import type { Pool } from "./kit";
import type { FloorPalette } from "./palette";

/**
 * What surrounds a crew figure (#476): the light it gives off, and its status's props and moments
 * (thinking dots, the beacon's ring, what it waits on, smoke, confetti, a mug, what it carries).
 */

/** The crew's pools of parts, and its materials. */
export interface Painter {
  readonly m: CrewMaterials;
  pool(
    part: Part,
    material: Material,
    opts?: { colours?: boolean; cast?: boolean; order?: number },
  ): Pool;
}

/** A laptop's screen on its owner's face. */
const SCREEN: Rgb = [0.62, 0.78, 1];
const FAILED = tipColour("failed");
const CALLING = tipColour("approval");
const CONFETTI: Rgb[] = [
  oklchToSrgb(0.8, 0.16, 70),
  oklchToSrgb(0.68, 0.15, 240),
  oklchToSrgb(0.66, 0.2, 25),
  oklchToSrgb(0.72, 0.17, 155),
];
const dimmed = ([r, g, b]: Rgb, k: number): Rgb => [r * k, g * k, b * k];

/**
 * The light a figure gives off: a halo round its lit tip, a pool of its status colour on the
 * floor when it needs a person (amber) or failed (red), and its laptop's screen while it works
 * at its desk.
 */
export function drawGlows(
  kit: Painter,
  f: FigureFrame,
  status: FigureStatus,
  pose: FigurePose,
  base: Matrix4,
  upper: Matrix4,
  ctx: CrewFrame,
): void {
  const glow = kit.pool("glow", kit.m.glow, { colours: true, order: 4 });
  const facing = (at: Vector3, w: number, h = w) =>
    new Matrix4().compose(at, ctx.view, new Vector3(w, h, 1));
  const calls = status !== "failed" && waitsOnPerson(f.agent);
  const halo =
    status === "approval" ? 0.62 : status === "working" || status === "thinking" ? 0.34 : 0;
  if (halo > 0)
    glow.push(
      facing(new Vector3(0, TIP_Y, 0).applyMatrix4(upper), halo),
      dimmed(pose.tip.colour, pose.tip.glow * (status === "approval" ? 0.85 : 0.6)),
    );
  if ((calls || status === "failed") && !f.ghost) {
    const beat = status === "approval" ? 0.35 + 0.45 * pose.tip.glow : 0.45;
    kit
      .pool("spot", kit.m.spot, { colours: true, order: 1 })
      .push(
        base.clone().multiply(new Matrix4().makeScale(1.3, 1, 1.3)),
        dimmed(calls ? CALLING : FAILED, beat),
      );
  }
  if (!f.desk || f.stride !== null || (status !== "working" && status !== "thinking")) return;
  const top = f.y + DESK.h;
  glow.push(facing(new Vector3(f.x, top + 0.13, f.z + 0.3), 0.62, 0.46), dimmed(SCREEN, 0.34));
  kit
    .pool("lid", kit.m.white)
    .push(
      new Matrix4()
        .makeRotationX(LID.tilt)
        .setPosition(f.x, top + 0.014 + LID.h * 0.5, f.z + STAND_BEHIND + LID.z + 0.026),
    );
}

/** The status extras around a figure and its moments. */
export function drawExtras(
  kit: Painter,
  f: FigureFrame,
  status: FigureStatus,
  since: number,
  pose: FigurePose,
  upper: Matrix4,
  ctx: CrewFrame,
  p: FloorPalette,
): void {
  const { t } = ctx;
  const loops = !ctx.reduced && !ctx.still;
  const phase = phaseOf(f.agent.seed);
  const tip = upper.clone().multiply(new Matrix4().makeTranslation(0, TIP_Y, 0));
  const at = (m: Matrix4, v: Vec3) => m.clone().multiply(new Matrix4().makeTranslation(...v));
  const age = t - since;
  const carried = f.carry ?? (f.stamping ? "crate" : null);
  if (carried)
    kit
      .pool(carried, kit.m.clay, { colours: true, cast: true })
      .push(
        at(upper, carried === "crate" ? [0, 0.32, 0.27] : [0, 0.31, 0.24]),
        carried === "crate" ? p.wood : p.paper,
      );
  switch (status) {
    case "thinking": {
      const spin = loops ? ((t / 2.4 + phase) % 1) * Math.PI * 2 : 0;
      kit.pool("dots", kit.m.ink).push(tip.clone().multiply(new Matrix4().makeRotationY(spin)));
      break;
    }
    case "approval": {
      if (!loops) break;
      const k = beaconRing(t, phase);
      kit
        .pool("halo", kit.m.halo, { colours: true, order: 3 })
        .push(
          tip.clone().multiply(new Matrix4().makeScale(1 + 1.8 * k, 1, 1 + 1.8 * k)),
          dimmed(pose.tip.colour, (1 - k) * 0.9),
        );
      break;
    }
    case "blocked": {
      const icon = blockedIcon(f.agent.blockedOn);
      if (icon)
        kit
          .pool(`icon:${icon}`, kit.m.clay, { colours: true })
          .push(at(upper, [0.17, TIP_Y - 0.02, 0.04]), p.dark ? p.paper : p.ink);
      break;
    }
    case "failed":
      if (loops)
        for (const puff of smokeAt(f.agent.seed, age, phase))
          if (puff.scale > 0)
            kit
              .pool("puff", kit.m.smoke)
              .push(
                at(tip, puff.at).multiply(
                  new Matrix4().makeScale(puff.scale, puff.scale, puff.scale),
                ),
              );
      break;
    case "done":
      if (loops && age < CONFETTI_S)
        for (const piece of confettiAt(f.agent.seed, age))
          kit.pool("confetti", kit.m.clay, { colours: true }).push(
            at(tip, piece.at)
              .multiply(new Matrix4().makeRotationFromEuler(eulerOf(piece.spin)))
              .multiply(new Matrix4().makeScale(piece.scale, piece.scale, piece.scale)),
            CONFETTI[piece.colour],
          );
      break;
    case "idle":
      if (!carried)
        kit.pool("mug", kit.m.clay, { colours: true }).push(at(upper, pose.handR), p.paper);
      break;
    default:
      break;
  }
}

const spinEuler = new Euler();
const eulerOf = (spin: number) => spinEuler.set(spin, spin * 0.7, spin * 0.3);
