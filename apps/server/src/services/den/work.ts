import {
  type DenItem,
  type FactoryItem,
  type FactoryWorkItem,
  factoryNeed,
  factoryNeedLabel,
  type GitHubPrRef,
  isActiveSession,
  type Project,
  type SessionStatus,
  type UserRequestRef,
} from "@codeden/contracts";
import type { FactoryContext } from "../factory/context";
import { ownedPr, prState } from "../factory/pr-status";
import { mergeQueue } from "../factory/queue";
import { workItem } from "../factory/status";
import type { Interval, StepSpan } from "../factory/step-times";
import { ACTIVE_STAGES, WAITING_STAGES } from "../factory/store";
import { trailOf } from "./trail";

/** One piece of work on its way into the Den, with what the factory knows around it. */
export interface Work {
  item: FactoryItem;
  /** As the Factory view lists it. */
  shown: FactoryWorkItem;
  /** The open pull request the factory still holds for it. */
  openPr: GitHubPrRef | null;
  /** Its pull request waits for a person to merge it. */
  prWaitsForYou: boolean;
  /** It waits in the queue on an issue that is held out of the loop: parked, not in flight. */
  held: boolean;
  /** The status of the session working on it (`shown.activeSessionId`); null when there is none. */
  session: SessionStatus | null;
  /** That session has a question or an approval open, in a turn or since its last one. */
  asking: boolean;
}

export const isWaiting = (i: FactoryItem) => WAITING_STAGES.includes(i.stage);
const inFlight = (w: Work) =>
  ACTIVE_STAGES.includes(w.item.stage) || (isWaiting(w.item) && !w.held);

/** A project's items with what the factory's own rules say about them. `held`: issue numbers. */
export function workOf(
  ctx: FactoryContext,
  project: Project,
  items: readonly FactoryItem[],
  held: ReadonlySet<number>,
): Work[] {
  const queue = new Set(mergeQueue(ctx, project, items).map((i) => i.id));
  return items.map((item) => {
    const openPr = ownedPr(ctx, item);
    return {
      item,
      shown: workItem(item, openPr),
      openPr,
      prWaitsForYou:
        openPr !== null && prState(item, project, queue.has(item.id)) === "waiting_for_you",
      // An automatic revert carries the issue it reverts, and no hold parks it (`itemHeld`).
      held: item.source !== "revert" && item.issue !== null && held.has(item.issue.number),
      session: null,
      asking: false,
    };
  });
}

/** What a person has to do for it now (`factoryNeed`), worded as in the Factory view. */
function needOf(w: Work, now: Date): DenItem["need"] {
  const kind = factoryNeed(w.shown, {
    now: now.getTime(),
    ownsOpenPr: w.openPr !== null,
    recovering: w.shown.recovering,
    stoppedOnPurpose: w.shown.stoppedOnPurpose,
    prWaitsForYou: w.prWaitsForYou,
    agentWaiting: w.session === "waiting" || w.asking,
    specPending: w.shown.specApproval === "pending",
  });
  if (!kind) return null;
  const { attempts } = w.shown;
  return { kind, label: factoryNeedLabel(kind, { attempts, prNumber: w.openPr?.number ?? null }) };
}

const finishedAt = (i: FactoryItem) => i.finishedAt ?? (i.stage === "merged" ? i.mergedAt : null);

/**
 * Whether the Den shows it: work in flight, work that waits on a person however long ago it
 * stopped, failed work the loop puts back by itself, and whatever finished today. Issues by
 * authors who aren't trusted (`ignored`) and held ones are no work of the factory's.
 */
export function mayShow(w: Work, now: Date, dayStart: string): boolean {
  if (inFlight(w)) return true;
  if (w.item.stage === "ignored" || isWaiting(w.item)) return false;
  if (needOf(w, now) !== null || w.shown.recovering) return true;
  return (finishedAt(w.item) ?? "") >= dayStart;
}

/** What is read for all the work at once, narrowed to one item. */
export interface WorkFacts {
  askedFor: UserRequestRef | null;
  stays: readonly StepSpan[];
  /** Turns of every session that worked on it. */
  turns: readonly Interval[];
  today: Interval;
}

export function denItem(w: Work, facts: WorkFacts): DenItem {
  const { item, shown } = w;
  const need = needOf(w, new Date(facts.today.end));
  const over = !inFlight(w) && need === null && !shown.recovering;
  const session = !over && w.session && isActiveSession({ status: w.session }) ? w.session : null;
  return {
    id: item.id,
    projectId: item.projectId,
    title: item.title,
    type: item.type,
    stage: item.stage,
    step: shown.step,
    source: item.source,
    issue: item.issue,
    pr: item.pr,
    // A revert carries the issue of the work it takes back, which isn't what was asked for.
    askedFor: item.source === "issue" ? facts.askedFor : null,
    attempts: item.attempts,
    activeSessionId: session || (!over && w.asking) ? shown.activeSessionId : null,
    working: session === "running" || session === "starting",
    need,
    reason: item.reason,
    createdAt: item.createdAt,
    finishedAt: finishedAt(item),
    trail: trailOf({ step: shown.step, over }, facts.stays, facts.turns, facts.today),
  };
}
