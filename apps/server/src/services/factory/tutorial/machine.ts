import { isDeepStrictEqual } from "node:util";
import {
  type GitHubPrRef,
  TUTORIAL_MOVED_ON,
  type Tutorial,
  type TutorialMoment,
  type TutorialMomentKind,
  type TutorialProblem,
  type TutorialStep,
  tutorialMomentId,
} from "@codeden/contracts";
import { conflict } from "../../errors";

/**
 * How the tutorial moves on by itself (§13): pure, from what is true right now. It looks at the
 * state of things rather than at single events, so nothing is missed over a restart and nothing
 * counts twice. A moment is added only when the thing it names is really there, in the order it
 * happened, and a step ends only on its own moment. What the person answers is in
 * `tutorial-service.ts`.
 */

/** What the tutorial needs to know, read by `facts.ts`. */
export interface Facts {
  /** What is missing on this computer (only read in `ready`). */
  missing: TutorialProblem | null;
  /** The tutorial's project; null before it exists. */
  project: ProjectFacts | null;
  app: AppFacts | null;
  /** The work for the person's request, once the factory knows about it. */
  change: ChangeFacts | null;
  scout: ScoutFacts | null;
}

export interface ProjectFacts {
  /** Removed from CodeDen, in the full app. */
  archived: boolean;
  /** Whether a factory mode is on. */
  factory: boolean;
  /** Whether that is the dark factory, the one with a scout. */
  dark: boolean;
  /**
   * Null while it isn't. `in_den`: "go" starts it again. `elsewhere`: by its own switch in the full
   * app. `everywhere`: by the switch for every factory. Those two stand until they are released.
   */
  stopped: "in_den" | "elsewhere" | "everywhere" | null;
  /** Why the factory paused itself; `budget` when only the day's spend holds it. */
  paused: { reason: string; budget: boolean } | null;
  /** Where it is on GitHub, if it is. */
  repository: Tutorial["connected"];
  /** Its settings, while it is a factory. */
  limits: Tutorial["limits"];
  /** Their other factories: the ones that run, and the ones the Den's stop stopped with it. */
  others: { running: string[]; stopped: string[] };
}

export interface AppFacts {
  running: boolean;
  url: string | null;
  /** The commit it was started from. */
  sha: string | null;
  /** Why it doesn't run, and while it does, why it couldn't look for a newer version. */
  error: string | null;
  lag: string | null;
}

export interface ChangeFacts {
  /** The factory's own id for it. */
  item: string;
  stage: "waiting" | "building" | "checking" | "merged" | "stopped" | "dropped";
  /** Past the plan: the change itself is being written, or is there. */
  planned: boolean;
  /** Another agent reviews it, or did. */
  reviewed: boolean;
  /** Rounds of revision so far. */
  rounds: number;
  pr: GitHubPrRef | null;
  mergedAt: string | null;
  mergeSha: string | null;
  /** Whether the running app was started from a commit that has it. */
  live: boolean;
  /** Why it stopped or was dropped. */
  reason: string | null;
  /** Why no agent can start on it now. */
  waiting: string | null;
  /** What went wrong outside the change, while the factory tries again by itself. */
  retrying: string | null;
}

export interface ScoutFacts {
  /** An agent of the scout is really looking. */
  looking: boolean;
  /** Its first round since the dark factory was switched on is over. */
  over: boolean;
  /** Why that round was cut short. */
  note: string | null;
  /** The first issue it filed. */
  found: { title: string; number: number; url: string } | null;
  /** Why it can't start looking now. */
  waiting: string | null;
  /** It never looks by itself: the person has switched that off. */
  off: boolean;
}

export type NewMoment = TutorialMoment extends infer M
  ? M extends M
    ? Omit<M, "at">
    : never
  : never;

/** The tutorial with these moments added, and at `step` when one is given. */
export function moved(
  t: Tutorial,
  now: Date,
  moments: NewMoment[],
  change: Partial<Tutorial> = {},
): Tutorial {
  const at = now.toISOString();
  const added = moments.map((m) => ({ ...m, at }) as TutorialMoment);
  // What stood in the way belongs to where it was.
  const problem = change.step && change.step !== t.step ? null : t.problem;
  return { ...t, problem, ...change, moments: [...t.moments, ...added] };
}

/** The project it made; an answer that comes before there is one is out of date. */
export function projectOf(t: Tutorial): string {
  if (!t.projectId) throw conflict("The tutorial has no project yet.", TUTORIAL_MOVED_ON);
  return t.projectId;
}

export function withProblem(t: Tutorial, problem: TutorialProblem | null): Tutorial {
  return isDeepStrictEqual(t.problem, problem) ? t : { ...t, problem };
}

export const problem = (
  kind: TutorialProblem["kind"],
  detail: string | null = null,
  fix: TutorialProblem["fix"] = null,
): TutorialProblem => ({ kind, detail, fix });

/** The moments since the last of `kind`, that one included; none when it never happened. */
function since(t: Tutorial, kind: TutorialMomentKind): TutorialMoment[] {
  const from = t.moments.findLastIndex((m) => m.kind === kind);
  return from < 0 ? [] : t.moments.slice(from);
}

/** What the person asked for last, and the id their words have. */
export function lastAsk(t: Tutorial): { text: string; id: string; at: string } | null {
  const index = t.moments.findLastIndex((m) => m.kind === "asked");
  const said = t.moments[index];
  return said?.kind === "asked"
    ? { text: said.text, id: tutorialMomentId(t.id, index), at: said.at }
    : null;
}

export interface FiledIssue {
  number: number;
  url: string;
}

/** The issue filed for it, once it exists. */
export function filedIssue(t: Tutorial): FiledIssue | null {
  const filed = since(t, "asked").find((m) => m.kind === "filed");
  return filed?.kind === "filed" ? { number: filed.number, url: filed.url } : null;
}

/** What the factory took it on as, once it has. */
export function takenOnAs(t: Tutorial): string | null {
  const taken = since(t, "asked").find((m) => m.kind === "picked_up");
  return taken?.kind === "picked_up" ? taken.item : null;
}

/**
 * Since when what a scout did counts; null while the project is no dark factory. When the person
 * switched it themselves, that may have been noticed later than it was done, so all of the
 * project's time counts: it had no scout before.
 */
export function darkSince(t: Tutorial): string | null {
  const on = t.moments.findLast((m) => m.kind === "dark_on" || m.kind === "dark_off");
  if (on?.kind !== "dark_on") return null;
  return on.how === "guide" ? on.at : t.createdAt;
}

/** When the tutorial came to stopping, by whatever came before it. */
export const stopSince = (t: Tutorial): string | null =>
  t.moments.findLast(
    ({ kind }) =>
      kind === "found" ||
      kind === "found_nothing" ||
      kind === "dark_skipped" ||
      kind === "dark_off" ||
      kind === "scout_off",
  )?.at ?? null;

/** What only another try of the person's gets past: nothing that happens settles it. */
const STICKS: ReadonlySet<TutorialProblem["kind"]> = new Set(["setup", "issue", "own_settings"]);

/** Steps in which things go on without the person; in the others the tutorial waits for them. */
const GOES_ON: ReadonlySet<TutorialStep> = new Set(["switch_on", "change", "scout"]);

/** What needs nobody: the factory carries on as soon as it can. */
const GOES_ON_BY_ITSELF: ReadonlySet<TutorialProblem["kind"]> = new Set(["waiting", "retrying"]);

/** Whether a step is under way: with something in the way, it goes on once they are back. */
export const isUnderWay = (t: Tutorial): boolean =>
  t.status === "active" &&
  GOES_ON.has(t.step) &&
  (!t.problem || GOES_ON_BY_ITSELF.has(t.problem.kind));

/** Steps the project's factory works in: from here on its state matters. */
const RUNNING: ReadonlySet<TutorialStep> = new Set([
  "ask",
  "change",
  "look",
  "dark",
  "scout",
  "stop",
  "stopped",
]);

/** Whether the project is meant to be a factory by now: from the moment it became one. */
const isOnByNow = (t: Tutorial) =>
  RUNNING.has(t.step) || (t.step === "switch_on" && t.moments.some((m) => m.kind === "factory_on"));

/** The tutorial as it is once `facts` are taken in; the same object when they change nothing. */
export function advance(t: Tutorial, facts: Facts, now: Date): Tutorial {
  if (t.status !== "active") return t;
  if (facts.project?.archived)
    return moved(t, now, [{ kind: "removed" }], { status: "ended", problem: null, appUrl: null });
  const url = facts.app?.running ? facts.app.url : null;
  const limits = facts.project?.limits ?? null;
  const isSame = t.appUrl === url && isDeepStrictEqual(t.limits, limits);
  const current = isSame ? t : { ...t, appUrl: url, limits };
  // Connected or disconnected in the full app meanwhile: that is another question.
  const connected = elsewhere(t, facts.project?.repository ?? null);
  if (t.step === "repository" && !isDeepStrictEqual(t.connected, connected))
    return { ...current, connected, proposal: null, problem: null };
  // Switched in the settings, which is what the guide asks for, whatever stood in the way before.
  if (t.step === "dark" && facts.project?.dark)
    return moved(current, now, [{ kind: "dark_on", how: "settings" }], { step: "scout" });
  if (t.problem && STICKS.has(t.problem.kind)) return current;
  if (isOnByNow(t) && facts.project && !facts.project.factory)
    return withProblem(current, problem("switched_off"));
  switch (t.step) {
    case "ready":
      return withProblem(current, facts.missing);
    case "switch_on":
      return switchOn(current, facts, now);
    case "change":
      return change(current, facts, now);
    case "scout":
      return scout(current, facts, now);
    case "stop":
      if (!facts.project?.stopped) return withProblem(current, null);
      return moved(current, now, [stoppedNow(facts.project)], { step: "stopped" });
    case "stopped":
      if (!facts.project) return current;
      if (!facts.project.stopped)
        return moved(current, now, [{ kind: "resumed" }], { step: "leave" });
      // Stopped in the Den they are asked to say go, which starts nothing that was stopped elsewhere.
      return withProblem(current, facts.project.stopped === "in_den" ? null : heldUp(facts));
    default:
      // The person's turn: only their answer moves it on.
      return current.problem?.kind === "switched_off" ? withProblem(current, null) : current;
  }
}

/**
 * The repository the project has, unless it is the very one that is proposed: then the push to it
 * was cut off, or just done, and the same yes finishes it (`repository.ts`).
 */
function elsewhere({ proposal }: Tutorial, there: Tutorial["connected"]): Tutorial["connected"] {
  const proposed = proposal && `${proposal.owner}/${proposal.name}`.toLowerCase();
  return there?.repository.toLowerCase() === proposed ? null : there;
}

/** The app has to run once before there is anything to look at. */
function switchOn(t: Tutorial, { app, project }: Facts, now: Date): Tutorial {
  if (!project?.factory) return t;
  if (app?.running && app.url)
    return moved(t, now, [{ kind: "app_running" }], { step: "ask", appUrl: app.url });
  if (t.appStopped) return withProblem(t, problem("app_stopped"));
  return withProblem(t, app?.error ? problem("app", app.error) : null);
}

const STOPS = {
  in_den: "stopped",
  elsewhere: "stopped_elsewhere",
  everywhere: "all_stopped",
} as const;

/** What holds the whole factory up: the person's own stop first, then its own reasons. */
function heldUp(facts: Facts): TutorialProblem | null {
  const { project } = facts;
  if (project?.stopped) return problem(STOPS[project.stopped]);
  if (project?.paused)
    return problem(project.paused.budget ? "budget" : "paused", project.paused.reason);
  return null;
}

/** From the issue to the running app: every line is something the loop, or GitHub, really did. */
function change(t: Tutorial, facts: Facts, now: Date): Tutorial {
  const work = facts.change;
  const so = since(t, "asked");
  const told = (kind: TutorialMomentKind) => so.some((m) => m.kind === kind);
  if (!told("filed")) return t;
  if (!work) return withProblem(t, heldUp(facts));

  const news: NewMoment[] = [];
  const started = work.stage !== "waiting";
  if (!told("picked_up")) news.push({ kind: "picked_up", item: work.item });
  if (started && work.planned && !told("building")) news.push({ kind: "building" });
  if (work.reviewed && work.pr && !told("reviewing"))
    news.push({ kind: "reviewing", number: work.pr.number, url: work.pr.url });
  const back = so.filter((m) => m.kind === "sent_back").length;
  for (let round = back; round < work.rounds; round++) news.push({ kind: "sent_back" });
  if (work.stage === "merged" && work.pr && !told("merged"))
    news.push({ kind: "merged", number: work.pr.number, url: work.pr.url });

  if (work.stage === "dropped")
    return moved(t, now, [...news, { kind: "dropped", reason: work.reason }], { step: "ask" });
  if (work.stage === "merged" && work.live)
    return moved(t, now, [...news, { kind: "live" }], { step: "look" });
  const next = news.length > 0 ? moved(t, now, news) : t;
  if (work.stage === "merged" && t.appStopped) return withProblem(next, problem("app_stopped"));
  return withProblem(next, changeProblem(facts, work, now));
}

/** The app looks every 30 seconds, and needs a moment to start: later than this isn't usual. */
const USUAL_MS = 90_000;

function changeProblem(facts: Facts, work: ChangeFacts, now: Date): TutorialProblem | null {
  if (work.stage === "merged") {
    const { app } = facts;
    if (app?.error) return problem("app", app.error);
    const isLate = now.getTime() - Date.parse(work.mergedAt ?? now.toISOString()) > USUAL_MS;
    return app?.running && isLate ? problem("app_behind", app.lag) : null;
  }
  if (work.stage === "stopped") return problem("work", work.reason);
  const held = heldUp(facts);
  if (held) return held;
  if (work.retrying) return problem("retrying", work.retrying);
  return work.waiting ? problem("waiting", work.waiting) : null;
}

/** Only the Den's stop takes their own factories with it. */
function stoppedNow({ stopped, others }: ProjectFacts): NewMoment {
  const where = stopped ?? "in_den";
  return { kind: "stopped", where, others: where === "in_den" ? others.stopped : [] };
}

const toStop = ({ project }: Facts) =>
  ({ step: "stop", others: project?.others.running ?? [] }) as const;

function scout(t: Tutorial, facts: Facts, now: Date): Tutorial {
  const seen = facts.scout;
  const told = since(t, "dark_on").some((m) => m.kind === "scouting");
  const news: NewMoment[] = !told && seen?.looking ? [{ kind: "scouting" }] : [];
  if (seen?.found) {
    const { title, number, url } = seen.found;
    return moved(t, now, [...news, { kind: "found", title, number, url }], toStop(facts));
  }
  // Without a scout there is nothing to wait for.
  if (facts.project && !facts.project.dark)
    return moved(t, now, [...news, { kind: "dark_off" }], toStop(facts));
  if (seen?.over)
    return moved(t, now, [...news, { kind: "found_nothing", note: seen.note }], toStop(facts));
  if (seen?.off) return moved(t, now, [...news, { kind: "scout_off" }], toStop(facts));
  const waits = seen?.waiting ? problem("waiting", seen.waiting) : null;
  return withProblem(news.length > 0 ? moved(t, now, news) : t, heldUp(facts) ?? waits);
}
