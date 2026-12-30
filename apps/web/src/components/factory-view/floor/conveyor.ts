import {
  type BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  RepeatWrapping,
} from "three";
import { srgbToHex } from "@/lib/oklch";
import { type LayoutSeat, SEAT_PITCH, type WorkshopLayout } from "../scene/layout";
import { canvasOf, colour, type Kit } from "./kit";
import type { FloorPalette } from "./palette";
import type { BoxSpec } from "./specs";
import { boxes } from "./specs";

/**
 * The merge conveyors (#420): one belt per row of seats, between side rails, with a roller at
 * each end and a gate at the way out. The belt runs, and the gate's light turns green, only
 * while a merged crate rides out to the dock; the rest of the time it stands still.
 */

/** The y of the belt's top, where crates sit. */
export const BELT_TOP = 0.24;
const BELT_D = 0.38;
/** Belt texture repeats per world unit, and the belt's speed (the crates' own). */
const PER_UNIT = 2;
const SPEED = 1.6;

export class Conveyor {
  readonly group = new Group();
  private readonly belt;
  private readonly gate = new MeshBasicMaterial({ toneMapped: false });
  private readonly gateOn;
  private readonly gateOff;

  constructor(layout: WorkshopLayout, p: FloorPalette, kit: Kit, unit: BoxGeometry) {
    kit.own(this.gate);
    this.gateOn = colour(p.lamp.green);
    this.gateOff = colour(p.lamp.green).multiplyScalar(p.dark ? 0.16 : 0.35);
    this.gate.color.copy(this.gateOff);
    this.belt = kit.canvasTexture(beltCanvas(p));
    this.belt.wrapS = RepeatWrapping;

    const rows = new Map<number, LayoutSeat[]>();
    for (const seat of layout.seats.merge) {
      const z = seat.desk?.z ?? 0;
      rows.set(z, [...(rows.get(z) ?? []), seat]);
    }
    const frame: BoxSpec[] = [];
    const lights: BoxSpec[] = [];
    const rollers: { x: number; z: number }[] = [];
    const beltMat = kit.matte(null, { map: this.belt });
    for (const [z, seats] of rows) {
      const xs = seats.map((s) => s.desk?.x ?? 0);
      const left = Math.min(...xs) - SEAT_PITCH / 2;
      const right = Math.max(...xs) + SEAT_PITCH / 2;
      const mid = (left + right) / 2;
      const len = right - left;
      for (const side of [-1, 1])
        frame.push({
          x: mid,
          y: 0.21,
          z: z + side * (BELT_D / 2 + 0.025),
          w: len,
          h: 0.09,
          d: 0.05,
        });
      // Legs under every seat's slot, and a brace along the floor.
      for (let i = 0; i <= seats.length; i++) {
        const x = left + 0.06 + (i * (len - 0.12)) / seats.length;
        for (const side of [-1, 1])
          frame.push({ x, y: 0.09, z: z + side * 0.17, w: 0.05, h: 0.18, d: 0.05 });
      }
      frame.push({ x: mid, y: 0.06, z, w: len - 0.12, h: 0.025, d: 0.03 });
      rollers.push({ x: left, z }, { x: right, z });

      const plane = new PlaneGeometry(len, BELT_D).rotateX(-Math.PI / 2);
      const uv = plane.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * len * PER_UNIT);
      const belt = new Mesh(kit.own(plane), beltMat);
      belt.position.set(mid, BELT_TOP, z);
      belt.receiveShadow = true;
      this.group.add(belt);

      // The gate crates leave through.
      const gx = right - 0.12;
      for (const side of [-1, 1])
        frame.push({
          x: gx,
          y: 0.38,
          z: z + side * (BELT_D / 2 + 0.05),
          w: 0.07,
          h: 0.76,
          d: 0.05,
        });
      frame.push({ x: gx, y: 0.78, z, w: 0.11, h: 0.08, d: BELT_D + 0.19 });
      lights.push(
        { x: gx + 0.02, y: 0.735, z, w: 0.05, h: 0.014, d: BELT_D },
        { x: gx, y: 0.78, z: z + BELT_D / 2 + 0.1, w: 0.06, h: 0.035, d: 0.012 },
      );
    }
    const steel = kit.gloss(p.steel, { roughness: 0.38, metalness: 0.65 });
    const drum = kit.own(new CylinderGeometry(0.045, 0.045, BELT_D, 16).rotateX(Math.PI / 2));
    for (const mesh of [
      boxes(kit, unit, steel, frame),
      boxes(kit, unit, this.gate, lights),
      kit.instanced(
        drum,
        steel,
        rollers.map((r) => new Mesh().matrix.clone().makeTranslation(r.x, BELT_TOP - 0.05, r.z)),
      ),
    ])
      if (mesh) this.group.add(mesh);
  }

  /** Runs the belt for `dt` seconds, or lets it stand. */
  run(dt: number, running: boolean): void {
    this.gate.color.copy(running ? this.gateOn : this.gateOff);
    if (running) this.belt.offset.x = (this.belt.offset.x - dt * SPEED * PER_UNIT) % 1;
  }
}

/** The belt: dark rubber with a rib and a faint chevron, along the way it runs. */
function beltCanvas(p: FloorPalette): HTMLCanvasElement {
  const canvas = canvasOf(64, 64);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = srgbToHex(p.belt);
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = "rgba(0, 0, 0, 0.4)";
  ctx.fillRect(0, 0, 3, 64);
  ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
  ctx.fillRect(3, 0, 2, 64);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.2)";
  ctx.lineWidth = 5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(26, 18);
  ctx.lineTo(40, 32);
  ctx.lineTo(26, 46);
  ctx.stroke();
  return canvas;
}
