import type { DenStay, FactoryTimeStep, PipelineStep } from "@codeden/contracts";
import type { Interval, StepSpan } from "../factory/step-times";

/**
 * A work item's day (`DenItem.trail`): its stays in the pipeline's steps, from the step history the
 * factory keeps for its Time per step report (`factory_item_steps`), clipped to today. Pure;
 * `read.ts` reads the inputs.
 */

/** The step history tells revise rounds and the wait for checks apart; the pipeline doesn't. */
const SHOWN_AS: Partial<Record<FactoryTimeStep, PipelineStep>> = {
  revise: "implement",
  checks: "review",
};

/**
 * The steps an item's builder works through in one go: its turn may have begun in the step before.
 * Into every other step the work is handed over, and the turn that did so runs on for a moment
 * (a builder ending its turn after opening the pull request). That isn't work on the new step, so
 * there only turns that began in the stay count.
 */
const BUILDERS_OWN: ReadonlySet<FactoryTimeStep> = new Set([
  "reproduce",
  "analyze",
  "implement",
  "revise",
]);

/** What is known of the item the stays belong to. */
export interface TrailItem {
  /** The step it is in now, as the pipeline shows it. */
  step: PipelineStep;
  /** It finished and nothing is left to do for it: it is in no step any more. */
  over: boolean;
}

/**
 * The item's stays within `today`, oldest first. `spans` are its own, oldest first; `turns` are
 * those of every session that worked on it.
 */
export function trailOf(
  item: TrailItem,
  spans: readonly StepSpan[],
  turns: readonly Interval[],
  today: Interval,
): DenStay[] {
  const stays: DenStay[] = [];
  for (const span of spans) {
    const open = span.leftAt === null;
    if (open && item.over) continue;
    const entered = Date.parse(span.enteredAt);
    const start = Math.max(entered, today.start);
    const end = span.leftAt === null ? today.end : Date.parse(span.leftAt);
    if (end < start || (!open && end === start)) continue;
    const counts = (turn: Interval) =>
      (turn.start >= entered || BUILDERS_OWN.has(span.step)) &&
      Math.min(turn.end, end) > Math.max(turn.start, start);
    const stay: DenStay = {
      // A stay still under way is the step the item shows now, so the two never disagree.
      step: open ? item.step : (SHOWN_AS[span.step] ?? (span.step as PipelineStep)),
      from: new Date(start).toISOString(),
      to: open ? null : span.leftAt,
      worked: turns.some(counts),
    };
    const last = stays.at(-1);
    // Waiting for the review and then for the checks is one wait at the same step.
    if (last && last.step === stay.step && last.worked === stay.worked && last.to === stay.from) {
      last.to = stay.to;
    } else {
      stays.push(stay);
    }
  }
  return stays;
}
