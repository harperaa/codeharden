import type { PipelineStep } from "@codeden/contracts";
import type { Day } from "./day";
import type { Piece } from "./pieces";

/** How long a piece of work that finds its own way spends in each step, in seconds. */
const PACE: Partial<Record<PipelineStep, number>> = {
  analyze: 9,
  reproduce: 8,
  implement: 16,
  review: 10,
  merge: 4,
};

/** Work a person started, or answered, finds its own way to main instead of the script's. */
export function findItsOwnWay(day: Day, piece: Piece): void {
  piece.pilot = true;
  const { type, step, id } = piece.work;
  const path: PipelineStep[] =
    type === "docs"
      ? ["implement", "merge"]
      : [type === "bug" ? "reproduce" : "analyze", "implement", "review", "merge"];
  const at = path.indexOf(step);
  let when = day.worked + (at < 0 ? 3 : 6);
  day.pilots = day.pilots.filter((p) => p.id !== id);
  for (const to of path.slice(at + 1)) {
    day.pilots.push({ at: when, id, to });
    when += PACE[to] ?? 0;
  }
  day.pilots.push({ at: when, id, to: "done" });
}
