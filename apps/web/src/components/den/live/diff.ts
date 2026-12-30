import { type DenEventName, type DenEvents, type DenWork, PLACE } from "../model/engine";
import type { Facts } from "./facts";

/**
 * What really happened between two snapshots, as the events the worlds act out. Pure, so it is
 * tested by itself. Each change is told once, and nothing is told on the first load: opening the
 * Den never replays the day.
 */
export type Change = {
  [K in DenEventName]: { name: K; event: DenEvents[K] };
}[DenEventName];

const change = <K extends DenEventName>(name: K, event: DenEvents[K]) =>
  ({ name, event }) as Change;

const over = (work: DenWork) => work.state === "done" || work.state === "dropped";

/**
 * The changes from `prev` to `next`, in the order to tell them. A single `reset` when the two
 * can't be told as changes: a new day, or work or a project that is gone.
 */
export function changesBetween(prev: Facts | null, next: Facts): Change[] {
  if (!prev) return [];
  const before = new Map(prev.works.map((w) => [w.id, w]));
  const after = new Set(next.works.map((w) => w.id));
  const projects = (facts: Facts) => facts.projects.map((p) => p.id).join("\n");
  if (
    prev.dayStart !== next.dayStart ||
    projects(prev) !== projects(next) ||
    prev.works.some((w) => !over(w) && !after.has(w.id))
  )
    return [change("reset", {})];

  return [
    ...ofTheFactory(prev, next),
    ...ofTheScouts(prev, next),
    ...next.works.flatMap((work) => ofTheWork(before.get(work.id), work)),
  ];
}

function ofTheFactory(prev: Facts, next: Facts): Change[] {
  const out: Change[] = [];
  if (prev.factory !== next.factory) out.push(change("factory", { factory: next.factory }));
  const ran = !prev.stopped && !prev.draining;
  if (next.stopped) {
    if (!prev.stopped) out.push(change("stopped", {}));
  } else if (next.draining) {
    if (!prev.draining) out.push(change("draining", {}));
  } else if (!ran) out.push(change("resumed", {}));
  return out;
}

function ofTheScouts(prev: Facts, next: Facts): Change[] {
  const out: Change[] = [];
  for (const project of next.projects) {
    const was = prev.projects.find((p) => p.id === project.id)?.scout ?? null;
    const is = project.scout;
    if (is?.phase !== was?.phase) out.push(change("scout", { project, phase: is?.phase ?? null }));
    // A new round starts counting from none again.
    const count = (is?.findings ?? 0) - (was?.findings ?? 0);
    if (is && count > 0) out.push(change("found", { project, count }));
  }
  return out;
}

function ofTheWork(was: DenWork | undefined, work: DenWork): Change[] {
  const out: Change[] = [];
  if (!was) out.push(change("filed", { work }));
  else {
    if (was.need && was.need.id !== work.need?.id) out.push(change("settled", { work }));
    if (was.step !== work.step && !over(work) && work.state !== "failed")
      out.push(
        change("step", { work, from: was.step, to: work.step, revised: revised(was, work) }),
      );
  }
  const wasOver = was !== undefined && over(was);
  if (work.state === "done") {
    if (!wasOver) out.push(change("shipped", { work }));
  } else if (work.state === "dropped") {
    if (!wasOver) out.push(change("dropped", { work }));
  } else if (work.state === "failed") {
    if (was?.state !== "failed") out.push(change("failed", { work }));
    else if (work.need && work.need.id !== was.need?.id) out.push(change("needs", { work }));
  } else if (work.need && work.need.id !== was?.need?.id) out.push(change("needs", { work }));
  return out;
}

/** Sent back by a review: another round, or back to the builder; never just back in the queue. */
function revised(was: DenWork, work: DenWork): boolean {
  if (work.step === "queued" || work.step === "intake") return false;
  return work.attempts > was.attempts || PLACE[work.step] < PLACE[was.step];
}
