import {
  LESSON_BRIEF_DELAY_MS,
  LESSON_EFFECT_BEFORE_DAYS,
  LESSON_MIN_AFTER_RUNS,
  LESSON_MIN_BEFORE_FAILURES,
  LESSON_NO_EFFECT_RATIO,
  VERIFICATION_LESSONS_IN_BRIEF,
  VERIFICATION_RUN_AREAS_MAX,
  type VerificationCause,
  type VerificationLesson,
  type VerificationLessonEffect,
  type VerificationLessonFigures,
  type VerificationLessonState,
  type VerificationLessonVerdict,
} from "@codeden/contracts";

/**
 * The learning loop's rules (`docs/codeharden-verification-design.md` §3.4), as pure functions:
 * which lessons reach a brief, when a listed lesson may enter briefs, and how a lesson is
 * measured against the failure it came from. No database, no clock.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The states whose lessons briefs and system prompts carry. */
export const IN_BRIEF_STATES: ReadonlySet<VerificationLessonState> = new Set([
  "in_briefs",
  "restored",
]);

/** Longest area the record keeps (a run's areas, a proposal's area). */
export const AREA_MAX = 300;

/** A file's folder cut to three levels; null for a file at the repository's root. */
function folderPath(path: string): string | null {
  const folders = path.split("/").filter(Boolean).slice(0, -1).slice(0, 3);
  return folders.length > 0 ? folders.join("/") : null;
}

/**
 * A file's folder, cut to three levels; null for a file at the repository's root, and for one
 * longer than `AREA_MAX` (never cut short: a shortened name would be another folder).
 */
export function folderOf(path: string): string | null {
  const folder = folderPath(path);
  return folder !== null && folder.length <= AREA_MAX ? folder : null;
}

/**
 * The folders a change touches, for `VerificationRun.areas`: each file's folder (three levels at
 * most), distinct and sorted. Null when there are more than `VERIFICATION_RUN_AREAS_MAX`, or a
 * folder is longer than the record keeps: such a change is counted in no area rather than in some
 * of them, and its run is still recorded.
 */
export function runAreas(files: readonly string[]): string[] | null {
  const folders = new Set<string>();
  for (const file of files) {
    const folder = folderPath(file);
    if (folder === null) continue;
    if (folder.length > AREA_MAX) return null;
    folders.add(folder);
  }
  return folders.size > VERIFICATION_RUN_AREAS_MAX ? null : [...folders].sort();
}

/**
 * Whether a run touches a lesson's area: some folder it changed is the area or lies under it. A
 * lesson without an area concerns every run. A run whose folders aren't known (stored before
 * phase 5, a factory run, a change too wide) touches no area.
 */
export function touchesArea(areas: readonly string[] | null, area: string | null): boolean {
  if (area === null) return true;
  if (areas === null) return false;
  return areas.some((a) => a === area || a.startsWith(`${area}/`));
}

/** The longest common folder of a run's folders; null when they share none or aren't known. */
export function commonArea(areas: readonly string[] | null): string | null {
  if (!areas || areas.length === 0) return null;
  const parts = areas.map((a) => a.split("/"));
  const first = parts[0] as string[];
  const common: string[] = [];
  for (let i = 0; i < first.length; i++) {
    if (parts.every((p) => p[i] === first[i])) common.push(first[i] as string);
    else break;
  }
  return common.join("/") || null;
}

/** A run, as the effect measure reads it. */
export interface EffectRun {
  id: string;
  startedAt: string;
  areas: readonly string[] | null;
}

/** The runs touching `area` that started in `[from, to)`. */
function runsIn(area: string | null, runs: readonly EffectRun[], from: number, to: number) {
  return runs.filter((r) => {
    const t = Date.parse(r.startedAt);
    return t >= from && t < to && touchesArea(r.areas, area);
  });
}

/**
 * The runs a lesson's "after" figures counted as of `now` (`lessonEffect`): the evidence a retired
 * lesson's replacement names.
 */
export function lessonAfterRuns(
  lesson: Pick<VerificationLesson, "area">,
  enteredBriefsAt: string,
  runs: readonly EffectRun[],
  now: number,
): Set<string> {
  return new Set(runsIn(lesson.area, runs, Date.parse(enteredBriefsAt), now + 1).map((r) => r.id));
}

/**
 * A lesson's figures over `[from, to)`: the runs touching its area that started then, and how
 * many of them failed with its cause (a run counts once, however many of its checks or findings
 * had the cause).
 */
export function lessonFigures(
  area: string | null,
  cause: VerificationCause,
  runs: readonly EffectRun[],
  causesOfRun: ReadonlyMap<string, ReadonlySet<VerificationCause>>,
  from: number,
  to: number,
): VerificationLessonFigures {
  const inWindow = runsIn(area, runs, from, to);
  const failures = inWindow.filter((r) => causesOfRun.get(r.id)?.has(cause)).length;
  return {
    runs: inWindow.length,
    failures,
    per10: inWindow.length === 0 ? null : (failures / inWindow.length) * 10,
  };
}

/** The verdict, in the design's order (§3.4, step 4). */
export function lessonVerdict(
  before: VerificationLessonFigures,
  after: VerificationLessonFigures,
): VerificationLessonVerdict {
  if (before.failures < LESSON_MIN_BEFORE_FAILURES) return "not_measurable";
  if (after.runs < LESSON_MIN_AFTER_RUNS) return "too_early";
  // after/afterRuns ≥ ratio × before/beforeRuns, in whole numbers so the threshold itself is
  // exact (floating point puts 8 in 12 after 5 in 6 just under 80%).
  const percent = Math.round(LESSON_NO_EFFECT_RATIO * 100);
  return 100 * after.failures * before.runs >= percent * before.failures * after.runs
    ? "no_effect"
    : "reduces";
}

/**
 * A verification lesson's effect as of `now`: "before" is the 30 days before it entered briefs,
 * "after" the time since. Null for a lesson without a cause (a factory lesson's copy).
 */
export function lessonEffect(
  lesson: Pick<VerificationLesson, "origin" | "cause" | "area">,
  enteredBriefsAt: string,
  runs: readonly EffectRun[],
  causesOfRun: ReadonlyMap<string, ReadonlySet<VerificationCause>>,
  now: number,
): VerificationLessonEffect | null {
  if (lesson.cause === null) return null;
  const entered = Date.parse(enteredBriefsAt);
  const before = lessonFigures(
    lesson.area,
    lesson.cause,
    runs,
    causesOfRun,
    entered - LESSON_EFFECT_BEFORE_DAYS * DAY_MS,
    entered,
  );
  const after = lessonFigures(lesson.area, lesson.cause, runs, causesOfRun, entered, now + 1);
  return {
    origin: lesson.origin,
    enteredBriefsAt,
    before,
    after,
    verdict: lessonVerdict(before, after),
  };
}

/**
 * Whether the lesson has reduced its cause on every day of the last `days` (the effect computed
 * as of each day's end, today's included): the `AGENTS.md` proposal's condition (§3.4, step 7).
 */
export function reducedForDays(
  lesson: Pick<VerificationLesson, "origin" | "cause" | "area">,
  enteredBriefsAt: string,
  runs: readonly EffectRun[],
  causesOfRun: ReadonlyMap<string, ReadonlySet<VerificationCause>>,
  now: number,
  days: number,
): boolean {
  if (now - Date.parse(enteredBriefsAt) < days * DAY_MS) return false;
  for (let k = 0; k < days; k++) {
    const effect = lessonEffect(lesson, enteredBriefsAt, runs, causesOfRun, now - k * DAY_MS);
    if (effect?.verdict !== "reduces") return false;
  }
  return true;
}

/** When a listed lesson may enter briefs: a day after it was first recorded, as the factory's. */
export function briefsFrom(lesson: Pick<VerificationLesson, "createdAt">): number {
  return Date.parse(lesson.createdAt) + LESSON_BRIEF_DELAY_MS;
}

/**
 * Whether a listed lesson enters briefs now (the promotion rule): it is a verification lesson,
 * listed, past its day, the project learns from reviews, and its run is one of this record's own
 * runs of the project's own work (`ownRun`): a lesson carried over from a set-aside record, or
 * from a run that was an outside pull request's, never enters by itself.
 */
export function promotable(
  lesson: VerificationLesson,
  now: number,
  learnFromReviews: boolean,
  ownRun: (runId: string) => boolean,
): boolean {
  return (
    learnFromReviews &&
    lesson.origin === "verification" &&
    lesson.state === "listed" &&
    lesson.importedFrom === null &&
    lesson.runId !== null &&
    ownRun(lesson.runId) &&
    briefsFrom(lesson) <= now
  );
}

/**
 * The verification lessons a brief or system prompt carries: in briefs, of this project, newest
 * first, at most `VERIFICATION_LESSONS_IN_BRIEF`. Nothing while the project doesn't learn.
 */
export function briefLessons(
  lessons: readonly VerificationLesson[],
  learnFromReviews: boolean,
): VerificationLesson[] {
  if (!learnFromReviews) return [];
  return lessons
    .filter((l) => l.origin === "verification" && IN_BRIEF_STATES.has(l.state))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt) || a.id.localeCompare(b.id))
    .slice(0, VERIFICATION_LESSONS_IN_BRIEF);
}

/**
 * The factory's brief lessons with the verification lessons after them, within the factory's own
 * cap: the verification lessons take at most `VERIFICATION_LESSONS_IN_BRIEF` of the places, and
 * only those that aren't already the factory's (by text).
 */
export function mergeBriefLessons(
  factory: readonly string[],
  verification: readonly string[],
  cap: number,
): string[] {
  const known = new Set(factory.map((t) => t.trim().toLowerCase()));
  const extra = verification
    .filter((t) => !known.has(t.trim().toLowerCase()))
    .slice(0, VERIFICATION_LESSONS_IN_BRIEF);
  const room = Math.max(0, cap - extra.length);
  return [...factory.slice(0, room), ...extra].slice(0, cap);
}

/**
 * A factory lesson's flag (§3.4, step 4): the factory keeps no cause, only how often reviewers
 * recorded the lesson and when last. Recorded again after it entered briefs means it didn't
 * prevent the finding: "no effect". Never forgotten by code, since Forget is final.
 */
export function factoryLessonNoEffect(
  lesson: { times: number; lastSeenAt: string },
  inBriefsAt: number,
): boolean {
  return lesson.times > 1 && Date.parse(lesson.lastSeenAt) > inBriefsAt;
}
