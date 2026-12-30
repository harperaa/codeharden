import type { PipelineStep } from "@codeden/contracts";
import type { WorkState } from "../../../model/engine";
import type { Stay } from "./pieces";

/**
 * How a piece of work crosses the sky. Its arc begins where the day stands when it is asked for,
 * and its star travels a quarter of a turn from there to main: how far it is along the arc is how
 * far along the work is. While an agent works on it the star moves on; while it waits it stands;
 * each new step takes it on to where that step begins. The day itself turns too slowly to show
 * any of that: one degree in four minutes. Work that takes longer than its quarter goes on with
 * the day, so a star never stands behind now.
 *
 * Places on the arc are minutes of the turn, like the hours of the day (`SkyState.angle`), and can
 * lie later than the day is.
 */

/** What part of the way belongs to each step: 0 is asked for, 1 is on main. */
const PART: Record<PipelineStep, [from: number, to: number]> = {
  intake: [0, 0],
  queued: [0, 0],
  analyze: [0.04, 0.26],
  reproduce: [0.04, 0.26],
  implement: [0.26, 0.62],
  review: [0.62, 0.86],
  merge: [0.86, 0.96],
  done: [1, 1],
  stopped: [0, 0],
  ignored: [0, 0],
};
/** Within a step nobody knows how long it takes: quickly at first, and never quite to its end. */
const MOST = 0.92;
const EASES_MIN = 4;
/** Work that was sent back never travels back: its repair takes it this part of the way that is left. */
const AGAIN = 0.3;

/** Whether the work goes on by itself in this state. */
export const moves = (state: WorkState) => state === "working" || state === "checking";

export interface Stretch {
  from: number;
  /** Null while it goes on. */
  to: number | null;
}

export interface Journey {
  /** What each stay of the work covers of its arc, in the order of its trail. */
  stretches: Stretch[];
  /** Where its star is at a minute of the day. */
  at(minute: number): number;
  /** Where it will be once it ships, at the earliest. */
  goal: number;
}

export interface JourneyOf {
  /** When it was asked for, as a minute of the day. */
  from: number;
  trail: Stay[];
  /** When it shipped; null for anything else. */
  shipped: number | null;
  dayMinutes: number;
}

/** The place of what shipped: the end of its quarter, or later if it took longer than that. */
export const arrival = (from: number, shipped: number, dayMinutes: number) =>
  Math.max(shipped, from + dayMinutes / 4);

export function journeyOf({ from, trail, shipped, dayMinutes }: JourneyOf): Journey {
  const place = (minute: number, way: number) => Math.max(minute, from + (way * dayMinutes) / 4);
  const stretches: Stretch[] = [];
  /** How far it had come when each stay began. */
  const before: number[] = [];
  let way = 0;
  for (const stay of trail) {
    before.push(way);
    const start = place(stay.from, way);
    if (stay.to !== null) way = goneOn(stay, way, stay.to);
    stretches.push({ from: start, to: stay.to === null ? null : place(stay.to, way) });
  }
  // The last of it goes all the way to the star it becomes.
  const last = stretches.at(-1);
  if (last && shipped !== null) last.to = arrival(from, shipped, dayMinutes);
  return {
    stretches,
    goal: from + dayMinutes / 4,
    at(minute) {
      if (shipped !== null && minute >= shipped) return arrival(from, shipped, dayMinutes);
      const i = trail.findLastIndex((stay) => stay.from <= minute);
      const stay = trail[i];
      if (!stay) return from;
      // While the factory stands still, so does everything in it.
      const isHeld = stay.state === "halted" && !stay.worked;
      const until = isHeld ? stay.from : Math.min(minute, stay.to ?? minute);
      return place(until, goneOn(stay, before[i] ?? 0, until));
    },
  };
}

/**
 * How far the work has come by a minute of one of its stays. When an agent worked in it and it
 * waits now, nobody knows since when: it counts as if it had worked on, which is somewhere in the
 * same step. A star on screen simply stands meanwhile (`SkyState.travel`).
 */
function goneOn({ step, state, worked, from }: Stay, way: number, until: number): number {
  if (!worked && !moves(state)) return way;
  const [begins, ends] = PART[step];
  const start = Math.max(way, begins);
  const isAgain = start > ends - 0.04;
  const end = isAgain ? start + (PART.merge[1] - start) * AGAIN : ends;
  const eased = 1 - Math.exp(-Math.max(0, until - from) / EASES_MIN);
  return start + Math.max(0, end - start) * MOST * eased;
}
