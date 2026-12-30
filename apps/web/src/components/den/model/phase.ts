import type { DenWork } from "./engine";
import { words } from "./words";

/** The stations every piece of work passes on its way, by the name each has in the Den. */
export const PHASES = ["Plan", "Build", "Review", "Merge"] as const;

const AT: Partial<Record<DenWork["step"], number>> = {
  analyze: 0,
  reproduce: 0,
  implement: 1,
  review: 2,
  merge: 3,
  done: 4,
};

/** Which of `PHASES` it is in; -1 before the first, 4 once it has shipped. */
export function phaseOf(work: DenWork): number {
  const at = AT[work.step];
  if (at !== undefined) return at;
  if (work.step !== "stopped") return -1;
  // It stopped where it had got to.
  const reached = work.trail.findLast((stay) => AT[stay.step] !== undefined);
  return AT[reached?.step ?? "intake"] ?? -1;
}

const BEING: Partial<Record<DenWork["step"], string>> = {
  intake: "Sorting",
  queued: "Starting on",
  analyze: "Planning",
  reproduce: "Reproducing",
  implement: "Building",
  review: "Reviewing",
  merge: "Merging",
};
/** What its agent is doing with it as a whole: "Building". */
export const beingDone = (work: DenWork): string => BEING[work.step] ?? "Working on";

const STANDS: Partial<Record<DenWork["step"], string>> = {
  intake: "Being sorted",
  queued: "Waiting for a free agent",
  analyze: "Planning",
  reproduce: "Reproducing the bug",
  implement: "Building",
  review: "In review",
  merge: "Waiting for its checks",
};
const NOW: Partial<Record<DenWork["state"], string>> = {
  done: "Shipped",
  dropped: "Dropped",
  needs: "Waiting for your answer",
  halted: "Standing still",
};

/** Its status in a few plain words, always with the phase it is in: "Building, round two". */
export function statusOf(work: DenWork): string {
  if (work.state === "failed") return work.need ? "Stopped, waiting for you" : "Stopped";
  const round = work.attempts ? `, round ${words(work.attempts + 1)}` : "";
  return NOW[work.state] ?? `${STANDS[work.step] ?? "In progress"}${round}`;
}

/** The same with what its agent does right now: "Building, round two: editing board.ts". */
export function whatNow(work: DenWork): string {
  const status = statusOf(work);
  const { doing } = work;
  if (work.state !== "working" || !doing || doing === "Thinking") return status;
  return `${status}: ${/^[A-Z][a-z]/.test(doing) ? doing.charAt(0).toLowerCase() + doing.slice(1) : doing}`;
}
