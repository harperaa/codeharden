import type { DenWork } from "../../../model/engine";
import type { Layout } from "./layout";
import type { Vec3 } from "./math";
import { HALL } from "./plan";

/**
 * Where work stands. `front`: before you, under a lamp. `poured`: made of your words just now.
 * `behind`: more is waiting than fits in sight, so it stands behind you.
 */
export type Zone =
  | "front"
  | "poured"
  | "queue"
  | "behind"
  | "plan"
  | "build"
  | "review"
  | "merge"
  | "leaving";

const [LEFT, MIDDLE, RIGHT] = HALL.tracks;
const rows = (depths: number[], tracks: number[]): Vec3[] =>
  depths.flatMap((z) => tracks.map((x): Vec3 => [x, 0, z]));

/**
 * The places of each station, first choice first. The middle track is the last choice, because it
 * is how things come to you and how they leave.
 */
const PLACES: Record<"queue" | "plan" | "build" | "review" | "merge", Vec3[]> = {
  queue: [...rows([-31, -40, -49], [RIGHT]), ...rows([-36, -46, -56, -70, -78], [RIGHT + 8])],
  plan: rows([-58, -68, -76], [LEFT, RIGHT, MIDDLE]),
  build: rows([HALL.build, -102, -110], [RIGHT, LEFT, MIDDLE]),
  review: rows([-124, -133, -142], [LEFT, RIGHT, MIDDLE]),
  merge: rows([-163, -171, -179], [MIDDLE, RIGHT, LEFT]),
};
/** Where the ones behind you roll in from. */
const BEHIND: Vec3 = [RIGHT, 0, 16];

export function placesOf(zone: Zone, layout: Layout): readonly Vec3[] {
  if (zone === "front") return layout.front;
  if (zone === "poured") return [layout.poured];
  if (zone === "behind" || zone === "leaving") return [BEHIND];
  return PLACES[zone];
}

/** The station a piece of work belongs to, by its step. */
export function stationOf(work: DenWork): Zone {
  switch (work.step) {
    case "analyze":
    case "reproduce":
      return "plan";
    case "implement":
      return "build";
    case "review":
    case "stopped":
      return "review";
    case "merge":
      return "merge";
    default:
      return "queue";
  }
}

/** How far its outside and its inside are cut on arrival at a step; tool calls take off the rest. */
export function cutOf(work: DenWork): [outside: number, inside: number] {
  switch (work.step) {
    case "intake":
    case "queued":
    case "ignored":
      return [0, 0];
    case "analyze":
    case "reproduce":
      return [0.06, 0];
    case "implement":
      // Sent back for another round, it keeps the shape it had.
      return work.attempts > 0 ? [0.9, 0.3] : [0.3, 0.05];
    case "review":
    case "stopped":
      return [0.93, 0.35];
    default:
      return [1, 1];
  }
}
