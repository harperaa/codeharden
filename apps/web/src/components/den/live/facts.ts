import { type DenItem, type DenSnapshot, isFactoryMode, withoutBidi } from "@codeden/contracts";
import { seedOf } from "../model/emitter";
import {
  type DenNeed,
  type DenState,
  type DenToday,
  type DenWork,
  PLACE,
  type WorkState,
} from "../model/engine";

/**
 * The server's snapshot as the worlds see it. Pure: the engine (`engine.ts`) keeps the objects
 * the worlds hold and `diff.ts` says what changed between two of these.
 */
export interface Facts {
  dayStart: number;
  factory: DenState["factory"];
  projects: DenState["projects"];
  works: DenWork[];
  stopped: boolean;
  draining: boolean;
  mergedToday: number;
}

/** What is known around the snapshot. */
export interface FactsContext {
  /** What each piece of work asks of the person, by item id. */
  needs: ReadonlyMap<string, DenNeed>;
  /** The message in this conversation a piece of work came from; null when it isn't there. */
  messageOf: (askedFor: NonNullable<DenItem["askedFor"]>) => string | null;
}

const ms = (iso: string) => Date.parse(iso);

export function factsOf(snapshot: DenSnapshot, context: FactsContext): Facts {
  const projects = new Map(snapshot.projects.map((p) => [p.id, p]));
  return {
    dayStart: ms(snapshot.dayStart),
    factory: snapshot.projects.some((p) => p.mode === "dark_factory") ? "dark" : "software",
    projects: snapshot.projects
      .filter((p) => isFactoryMode(p.mode))
      .map((p) => ({ ...p, name: withoutBidi(p.name) })),
    works: snapshot.items
      .filter((i) => i.stage !== "ignored" && projects.has(i.projectId))
      .map((item) => {
        const project = projects.get(item.projectId);
        const halted = snapshot.stopped || project?.killSwitch === true;
        return workOf(item, project?.name ?? "", halted, context);
      }),
    stopped: snapshot.stopped,
    draining: snapshot.draining,
    mergedToday: snapshot.mergedToday,
  };
}

/**
 * Whether the factories that ran finished their work and stopped by themselves. Every one has to
 * have done so: when one was cut short, here or anywhere else, its work is not done.
 */
export function drainedOut(was: Facts, now: Facts): boolean {
  const ran = was.projects.filter((p) => !p.killSwitch);
  return ran.every((p) => now.projects.some((n) => n.id === p.id && n.drained));
}

function workOf(
  item: DenItem,
  projectName: string,
  halted: boolean,
  { needs, messageOf }: FactsContext,
): DenWork {
  // None while the item still says so: it was settled here, and the server hasn't caught up yet.
  const need = needs.get(item.id) ?? null;
  const state = stateOf(item, { halted, waits: need !== null });
  const last = item.trail.at(-1);
  return {
    id: item.id,
    number: item.issue?.number ?? item.pr?.number ?? null,
    title: withoutBidi(item.title),
    type: item.type,
    projectId: item.projectId,
    projectName: withoutBidi(projectName),
    source: item.askedFor ? "you" : item.source === "issue" ? "issue" : "scout",
    fromMessage: item.askedFor ? messageOf(item.askedFor) : null,
    step: item.step,
    state,
    place: placeOf(item),
    attempts: item.attempts,
    need,
    doing: null,
    seed: seedOf(item.id),
    createdAt: ms(item.createdAt),
    finishedAt: item.finishedAt ? ms(item.finishedAt) : null,
    trail: item.trail.map((stay) => ({
      step: stay.step,
      state: stay === last && stay.to === null ? state : stayState(stay),
      worked: stay.worked,
      from: ms(stay.from),
      to: stay.to ? ms(stay.to) : null,
    })),
    raw: item,
  };
}

/** How a piece of work is now. `waits`: on the person, and they haven't answered here yet. */
function stateOf(item: DenItem, { halted, waits }: { halted: boolean; waits: boolean }): WorkState {
  switch (item.stage) {
    case "merged":
      return "done";
    case "reverted":
    case "rejected":
      return "dropped";
    case "failed":
      if (item.need) return "failed";
      // Stopped on purpose, or put back by the factory itself: then its stay is still open.
      return item.trail.at(-1)?.to === null ? "failed" : "dropped";
  }
  if (waits) return "needs";
  // Also where the factory was stopped: an agent that couldn't be stopped is still at work.
  if (item.working) return "working";
  if (halted) return "halted";
  return item.step === "review" || item.step === "merge" ? "checking" : "waiting";
}

function stayState(stay: DenItem["trail"][number]): WorkState {
  if (stay.worked) return "working";
  return stay.step === "review" || stay.step === "merge" ? "checking" : "waiting";
}

/** Where it stands on the way to main. Work that stopped stays where it got to. */
function placeOf(item: DenItem): number {
  if (item.step !== "stopped") return PLACE[item.step];
  const reached = item.trail.findLast((stay) => stay.step !== "stopped");
  return PLACE[reached?.step ?? "stopped"];
}

/**
 * Stopping puts what was being built back in the queue at once. The picture keeps it where the
 * stop caught it for as long as everything stands still, and it moves when the factory runs again.
 */
export function holdPlaces(prev: Facts | null, next: Facts): Facts {
  if (!prev) return next;
  const before = new Map(prev.works.map((w) => [w.id, w]));
  return {
    ...next,
    works: next.works.map((work) => {
      const was = before.get(work.id);
      if (work.state !== "halted" || work.step !== "queued" || !was || was.step === "queued")
        return work;
      return { ...work, step: was.step, place: was.place };
    }),
  };
}

const IN_FLIGHT: ReadonlySet<WorkState> = new Set([
  "waiting",
  "working",
  "checking",
  "needs",
  "halted",
]);
const QUEUED: ReadonlySet<DenWork["step"]> = new Set(["intake", "ignored", "queued"]);

/** The day in numbers, from the work as it is shown. */
export function todayOf(facts: Facts, works: readonly DenWork[], needsYou: number): DenToday {
  const by = (state: WorkState) => works.filter((w) => w.state === state).length;
  const budgets = facts.projects.flatMap((p) => p.dailyBudget.usd ?? []);
  return {
    merged: facts.mergedToday,
    working: by("working"),
    queued: by("waiting"),
    checking: by("checking"),
    needsYou,
    // Everything that has left the queue and isn't over, whether or not an agent is on it now.
    // An escalated one is out of the factory's hands: only a person can merge it.
    inFlight: works.filter(
      (w) => IN_FLIGHT.has(w.state) && !QUEUED.has(w.step) && w.raw.stage !== "escalated",
    ).length,
    spendUsd: facts.projects.reduce((sum, p) => sum + p.spendToday.usd, 0),
    budgetUsd: budgets.length > 0 ? budgets.reduce((a, b) => a + b, 0) : null,
  };
}
