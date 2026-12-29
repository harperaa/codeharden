import {
  lessonKey,
  PROPOSAL_REPEAT_COUNT,
  PROPOSAL_WINDOW_DAYS,
  SHARE_REPEAT_PROJECTS,
  SHARED_CHECK_ADOPT_LINE,
  VERIFICATION_LESSONS_IN_BRIEF,
  VerificationCause,
  type VerificationGlobalLesson,
  type VerificationLesson,
  type VerificationLessonEffect,
  type VerificationProposal,
  type VerificationShareCandidate,
} from "@codeden/contracts";
import type { FailureOccurrence } from "./learning-failures";
import { NOT_A_CHECK } from "./learning-proposals";
import { AREA_MAX, type EffectRun, IN_BRIEF_STATES, lessonEffect } from "./learning-rules";

/**
 * The rules of lessons and checks across projects (`docs/codeharden-verification-design.md`
 * §3.4, steps 8 and 9; phase 6), as pure functions: which lessons are offered for all projects,
 * which global lessons a project's briefs carry, how a global lesson and a code check are
 * measured, and how an adoption is counted. Nothing here shares anything: a global lesson exists
 * only once a person confirmed it (`learning-shared.ts`), and code never confirms one.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** One project's facts, as the candidates read them. */
export interface ShareFacts {
  projectId: string;
  lessons: readonly VerificationLesson[];
  /** Each verification lesson's effect, when it has entered briefs. */
  effects: ReadonlyMap<string, VerificationLessonEffect>;
  failures: readonly FailureOccurrence[];
}

/** The lesson states a "reduces" lesson may be offered from: those that reached briefs. */
const SHAREABLE_STATES = new Set([...IN_BRIEF_STATES, "in_repository"]);

/** The candidate key of a lesson that reduced its cause; of a cause recurring across projects. */
export const lessonCandidateKey = (lessonId: string) => `lesson:${lessonId}`;
export const recurCandidateKey = (cause: string) => `recurs:${cause}`;

/** Whether a global lesson already covers a lesson (by its source or its text). */
function covered(globals: readonly VerificationGlobalLesson[], lesson: VerificationLesson) {
  const key = lessonKey(lesson.text);
  return globals.some((g) => g.source.lessonId === lesson.id || g.key === key);
}

/**
 * The lessons offered for all projects (never shared by this; a person confirms one):
 * - a verification lesson whose verdict in its project is `reduces`;
 * - a cause seen on `PROPOSAL_REPEAT_COUNT` runs in `PROPOSAL_WINDOW_DAYS` days in each of
 *   `SHARE_REPEAT_PROJECTS` projects or more. Its source is the project with the most runs; the
 *   newest lesson in briefs with that cause in those projects, if any, gives the starting text.
 * Causes no lesson can prevent (a protected path, the infrastructure, `other`) are never offered,
 * and neither is what a global lesson already covers.
 */
export function shareCandidates(
  projects: readonly ShareFacts[],
  globals: readonly VerificationGlobalLesson[],
  now: number,
): VerificationShareCandidate[] {
  const out: VerificationShareCandidate[] = [];
  for (const p of projects) {
    for (const lesson of p.lessons) {
      const effect = p.effects.get(lesson.id);
      if (
        lesson.origin !== "verification" ||
        lesson.cause === null ||
        NOT_A_CHECK.has(lesson.cause) ||
        !SHAREABLE_STATES.has(lesson.state) ||
        effect?.verdict !== "reduces" ||
        (lesson.area !== null && lesson.area.length > AREA_MAX) ||
        covered(globals, lesson)
      ) {
        continue;
      }
      out.push({
        key: lessonCandidateKey(lesson.id),
        basis: "reduces",
        cause: lesson.cause,
        area: lesson.area,
        sourceProjectId: p.projectId,
        lessonId: lesson.id,
        text: lesson.text,
        projects: [],
        effect,
      });
    }
  }
  out.push(...recurringCandidates(projects, globals, now));
  return out;
}

function recurringCandidates(
  projects: readonly ShareFacts[],
  globals: readonly VerificationGlobalLesson[],
  now: number,
): VerificationShareCandidate[] {
  const from = now - PROPOSAL_WINDOW_DAYS * DAY_MS;
  // cause → project → runs with it
  const byCause = new Map<VerificationCause, Map<string, Set<string>>>();
  for (const p of projects) {
    for (const f of p.failures) {
      const at = Date.parse(f.at);
      if (NOT_A_CHECK.has(f.cause) || at < from || at > now) continue;
      const perProject = byCause.get(f.cause) ?? new Map<string, Set<string>>();
      perProject.set(p.projectId, (perProject.get(p.projectId) ?? new Set()).add(f.runId));
      byCause.set(f.cause, perProject);
    }
  }
  const out: VerificationShareCandidate[] = [];
  for (const [cause, perProject] of byCause) {
    const counted = [...perProject]
      .map(([projectId, runs]) => ({ projectId, runs: runs.size }))
      .filter((x) => x.runs >= PROPOSAL_REPEAT_COUNT)
      .sort((a, b) => b.runs - a.runs || a.projectId.localeCompare(b.projectId));
    if (counted.length < SHARE_REPEAT_PROJECTS) continue;
    if (globals.some((g) => g.state === "active" && g.cause === cause && g.area === null)) {
      continue;
    }
    const ids = new Set(counted.map((c) => c.projectId));
    const lesson = projects
      .filter((p) => ids.has(p.projectId))
      .flatMap((p) => p.lessons)
      .filter(
        (l) =>
          l.origin === "verification" &&
          l.cause === cause &&
          IN_BRIEF_STATES.has(l.state) &&
          !covered(globals, l),
      )
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt) || a.id.localeCompare(b.id))[0];
    out.push({
      key: recurCandidateKey(cause),
      basis: "recurs",
      cause,
      area: null,
      sourceProjectId: lesson?.projectId ?? (counted[0] as { projectId: string }).projectId,
      lessonId: lesson?.id ?? null,
      text: lesson?.text ?? null,
      projects: counted,
      effect: null,
    });
  }
  return out;
}

/** Whether a project is the one whose own lesson a global lesson came from. */
export const isSourceProject = (g: VerificationGlobalLesson, projectId: string) =>
  g.source.lessonId !== null && g.source.projectId === projectId;

/**
 * The global lessons a project's briefs may carry, newest confirmation first: active, not retired
 * there, and not the source lesson's own project (which carries that lesson). None while the
 * project doesn't learn from reviews.
 */
export function globalLessonsFor(
  globals: readonly VerificationGlobalLesson[],
  projectId: string,
  learnFromReviews: boolean,
): VerificationGlobalLesson[] {
  if (!learnFromReviews) return [];
  return globals
    .filter(
      (g) =>
        g.state === "active" && !g.retiredIn.includes(projectId) && !isSourceProject(g, projectId),
    )
    .sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt) || a.id.localeCompare(b.id));
}

/**
 * The project's own lessons, then the global ones, within the same cap: global lessons only take
 * the places the project's own lessons leave, and never repeat one by text.
 */
export function withGlobalLessons(own: readonly string[], global: readonly string[]): string[] {
  const known = new Set(own.map(lessonKey));
  const extra = global.filter((t) => {
    const key = lessonKey(t);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  return [...own, ...extra].slice(0, VERIFICATION_LESSONS_IN_BRIEF);
}

/**
 * A global lesson's effect in one project, from its confirmation. It is measured over the whole
 * repository (area null): its area names a folder of the source repository, which says nothing
 * about another one's.
 */
export function globalLessonEffect(
  g: VerificationGlobalLesson,
  projectId: string,
  runs: readonly EffectRun[],
  causesOfRun: ReadonlyMap<string, ReadonlySet<VerificationCause>>,
  now: number,
): VerificationLessonEffect {
  const area = g.source.projectId === projectId ? g.area : null;
  return lessonEffect(
    { origin: "verification", cause: g.cause, area },
    g.confirmedAt,
    runs,
    causesOfRun,
    now,
  ) as VerificationLessonEffect;
}

/**
 * A merged code check's effect (§3.4, step 9): its cause in its area, per 10 runs, the 30 days
 * before the merge against the time since, with a lesson's verdicts. Null for a proposal that
 * isn't a merged code check of a cause code checks. In another project (an adopted check), the
 * whole repository is measured, as for a global lesson.
 */
export function checkEffect(
  p: Pick<VerificationProposal, "cause" | "area">,
  mergedAt: string,
  runs: readonly EffectRun[],
  causesOfRun: ReadonlyMap<string, ReadonlySet<VerificationCause>>,
  now: number,
  sameProject: boolean,
): VerificationLessonEffect | null {
  const cause = VerificationCause.safeParse(p.cause);
  if (!cause.success) return null;
  return lessonEffect(
    { origin: "verification", cause: cause.data, area: sameProject ? p.area : null },
    mergedAt,
    runs,
    causesOfRun,
    now,
  );
}

/** The key of the shared check proposal made from a merged code check. */
export const sharedCheckKey = (codeCheckId: string) => `shared_check:${codeCheckId}`;

/**
 * "Adopted by N projects, improved in M": N counts adoptions; M those whose check reduces its
 * cause in the adopting project and whose decision recorded what it changed from the example.
 */
export function adoptionCounts(
  p: Pick<VerificationProposal, "decisions">,
  reducesIn: (projectId: string) => boolean,
): { adopted: number; improved: number; declined: number } {
  const adopted = p.decisions.filter((d) => d.decision === "adopt");
  return {
    adopted: adopted.length,
    improved: adopted.filter((d) => d.changes !== undefined && reducesIn(d.projectId)).length,
    declined: p.decisions.filter((d) => d.decision === "decline").length,
  };
}

/** The adopt line for a proposal. */
export const adoptLine = (proposalId: string) => `${SHARED_CHECK_ADOPT_LINE} ${proposalId}`;

const ADOPT_LINE = new RegExp(
  String.raw`^[ \t>*-]*${SHARED_CHECK_ADOPT_LINE}[ \t]+\`?([A-Za-z0-9_-]{1,100})\`?[ \t.]*$`,
  "gim",
);

/** The proposal ids an issue's body adopts, each on a line of its own. */
export function adoptedIds(body: string): string[] {
  return [...new Set([...body.matchAll(ADOPT_LINE)].map((m) => m[1] as string))];
}
