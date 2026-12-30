import { clamp, type Point, TAU } from "./math";
import { type Skyline, skyline } from "./skyline";

/**
 * Where everything stands for one size of the view, in CSS pixels. Midnight is straight down, under
 * the horizon; the day climbs on the left, passes overhead at noon and sets on the right. One day is
 * one full turn, clockwise, as the southern sky turns.
 */
export interface Layout {
  width: number;
  height: number;
  /** `phone`: sky above, conversation in the ground. `sideways`: sky left, conversation right. */
  shape: "wide" | "phone" | "sideways";
  /** The still point everything turns around. */
  poleX: number;
  poleY: number;
  /** Radius of the calm circle around it that holds the conversation; 0 when it stands elsewhere. */
  hub: number;
  horizon: number;
  /** Where the part of the sky that holds today's work ends on the right. */
  skyRight: number;
  /** The first and last radius that stay in view all day, and the space kept between two arcs. */
  firstLane: number;
  lastLane: number;
  laneGap: number;
  /** The farthest corner of the view from the pole. */
  far: number;
  /** Size of lines and stars, and of the hut. */
  line: number;
  hut: number;
  ridge: Skyline;
}

type Frame = Omit<Layout, "width" | "height" | "far" | "ridge">;

function phoneFrame(width: number, height: number): Frame {
  // A short phone, or one with its keyboard up, needs more ground for the conversation.
  const horizon = clamp(height * (height < 720 ? 0.41 : 0.475), 150, 430);
  const poleY = Math.max(horizon * 0.36, horizon - 18 - width * 0.56);
  return {
    shape: "phone",
    poleX: width / 2,
    poleY,
    hub: 0,
    horizon,
    skyRight: width,
    firstLane: 40,
    lastLane: Math.min(width / 2 - 11, horizon - poleY - 18, poleY + 40),
    laneGap: 9,
    line: 0.8,
    hut: 1,
  };
}

function sidewaysFrame(width: number, height: number): Frame {
  const horizon = height - 62;
  const poleX = Math.min(width * 0.27, horizon * 0.62);
  const poleY = horizon * 0.5;
  return {
    shape: "sideways",
    poleX,
    poleY,
    hub: 0,
    horizon,
    skyRight: poleX * 2,
    firstLane: 34,
    lastLane: Math.min(poleX, poleY, horizon - poleY) - 12,
    laneGap: 8,
    line: 0.8,
    hut: 0.9,
  };
}

function wideFrame(width: number, height: number): Frame {
  const horizon = height - clamp(height * 0.128, 96, 138);
  const poleY = horizon * 0.508;
  const hub = clamp(Math.min(height * 0.262, width * 0.235), 150, 270);
  return {
    shape: "wide",
    poleX: width / 2,
    poleY,
    hub,
    horizon,
    skyRight: width,
    firstLane: hub + 40,
    lastLane: poleY - 12,
    laneGap: 15,
    line: clamp(height / 900, 1, 1.35),
    hut: 1.4,
  };
}

export function layoutFor(width: number, height: number): Layout {
  const frame =
    width < 600
      ? phoneFrame(width, height)
      : height < 520
        ? sidewaysFrame(width, height)
        : wideFrame(width, height);
  const { poleX, poleY } = frame;
  const far = Math.hypot(Math.max(poleX, width - poleX), Math.max(poleY, height - poleY)) + 10;
  return { ...frame, width, height, far, ridge: skyline(width, frame) };
}

/** The place at a distance and an angle from the pole. */
export const fromPole = (layout: Layout, radius: number, angle: number): Point => [
  layout.poleX - Math.sin(angle) * radius,
  layout.poleY + Math.cos(angle) * radius,
];

/** The distance and the angle of a place, seen from the pole. */
export function toPole(layout: Layout, x: number, y: number): [radius: number, angle: number] {
  const dx = x - layout.poleX;
  const dy = y - layout.poleY;
  return [Math.hypot(dx, dy), (Math.atan2(-dx, dy) + TAU) % TAU];
}

/** How far from the pole one sees in a direction before the view's edge or the ground ends it. */
export function reach(layout: Layout, angle: number): number {
  const x = -Math.sin(angle);
  const y = Math.cos(angle);
  const margin = layout.shape === "wide" ? 16 : 9;
  const side = x < 0 ? layout.poleX : layout.skyRight - layout.poleX;
  let far = (side - margin) / Math.max(Math.abs(x), 1e-4);
  if (y < -1e-4) far = Math.min(far, (layout.poleY - 10) / -y);
  if (y > 1e-4) far = Math.min(far, (layout.horizon - layout.poleY - 14) / y);
  return far;
}
