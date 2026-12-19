import {
  type FactoryLesson,
  lessonInBriefsAt,
  PROPOSAL_WINDOW_DAYS,
  type VerificationCause,
  type VerificationCorrectionCount,
  type VerificationFinding,
  type VerificationFixRound,
  type VerificationLearningView,
  type VerificationLesson,
  type VerificationLessonView,
  type VerificationProcessEvent,
  type VerificationProposal,
} from "@codeden/contracts";
import {
  type Correction,
  causesByRun,
  corrections,
  type FailureOccurrence,
  failureOccurrences,
} from "./learning-failures";
import {
  briefLessons,
  briefsFrom,
  factoryLessonNoEffect,
  IN_BRIEF_STATES,
  lessonEffect,
} from "./learning-rules";
import type { PrCheck, PrRun, VerificationRecordDb } from "./record-db";

/**
 * What the learning loop reads of one project's record (`docs/codeharden-verification-design.md`
 * §3.4), and the page's view of it. Proposals have no projection table: they are read from the
 * records (`proposal.recorded`, then each `proposal.changed` carrying it whole).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LearningFacts {
  projectId: string;
  runs: PrRun[];
  checks: PrCheck[];
  findings: VerificationFinding[];
  fixes: VerificationFixRound[];
  process: VerificationProcessEvent[];
  lessons: VerificationLesson[];
  proposals: VerificationProposal[];
  /** When each lesson first entered briefs (its first record in a brief state). */
  enteredAt: Map<string, string>;
  failures: FailureOccurrence[];
  causes: Map<string, Set<VerificationCause>>;
  corrections: Correction[];
}

/**
 * Read one project's facts from the record. With `confirmedTools`, outside review findings count
 * only for the tools confirmed now, as on the page's Outside review heading: a removed tool's
 * findings stay in the record as history, out of the measures and proposals.
 */
export function readFacts(
  db: VerificationRecordDb,
  projectId: string,
  confirmedTools?: readonly string[],
): LearningFacts {
  const runs = db.runs({ projectId });
  const checks = db.checks({ projectId });
  const confirmed = confirmedTools && new Set(confirmedTools.map((n) => n.toLowerCase()));
  const findings = db
    .findings({ projectId })
    .filter(
      (f) =>
        !confirmed ||
        f.source !== "outside_review" ||
        (f.tool !== null && confirmed.has(f.tool.toLowerCase())),
    );
  const records = db.records({
    projectId,
    kinds: [
      "finding.recorded",
      "fix.started",
      "fix.finished",
      "finding.changed",
      "process.recorded",
      "proposal.recorded",
      "proposal.changed",
      "lesson.recorded",
      "lesson.changed",
    ],
  });
  const fixes = new Map<string, VerificationFixRound>();
  const proposals = new Map<string, VerificationProposal>();
  const process: VerificationProcessEvent[] = [];
  const enteredAt = new Map<string, string>();
  const addressedAt = new Map<string, string>();
  const findingState = new Map<string, VerificationFinding["state"]>();
  for (const r of records) {
    switch (r.kind) {
      case "finding.recorded":
      case "finding.changed": {
        // The latest move into addressed: a reopened alert fixed again is dated by the second
        // fix; a change that leaves it addressed keeps the date.
        const id = r.payload.id;
        if (r.kind === "finding.changed" && r.payload.state === "addressed") {
          if (findingState.get(id) !== "addressed") addressedAt.set(id, r.at);
        }
        findingState.set(id, r.payload.state);
        break;
      }
      case "fix.started":
      case "fix.finished":
        fixes.set(r.payload.id, r.payload);
        break;
      case "process.recorded":
        process.push(r.payload);
        break;
      case "proposal.recorded":
      case "proposal.changed":
        proposals.set(r.payload.id, r.payload);
        break;
      case "lesson.recorded":
      case "lesson.changed":
        if (IN_BRIEF_STATES.has(r.payload.state) && !enteredAt.has(r.payload.id)) {
          enteredAt.set(r.payload.id, r.at);
        }
        break;
      default:
        break;
    }
  }
  const failures = failureOccurrences(runs, checks, findings);
  const fixList = [...fixes.values()];
  return {
    projectId,
    runs,
    checks,
    findings,
    fixes: fixList,
    process,
    lessons: db.lessons(projectId),
    proposals: [...proposals.values()],
    enteredAt,
    failures,
    causes: causesByRun(failures),
    corrections: corrections(fixList, findings, addressedAt),
  };
}

const PROPOSAL_ORDER: Record<VerificationProposal["state"], number> = {
  open: 0,
  filed: 1,
  merged: 2,
  dismissed: 3,
};

/** Corrections of the last 30 days, by cause, most first. */
function correctionCounts(list: readonly Correction[], now: number): VerificationCorrectionCount[] {
  const from = now - PROPOSAL_WINDOW_DAYS * DAY_MS;
  const byCause = new Map<string, VerificationCorrectionCount>();
  for (const c of list) {
    if (Date.parse(c.at) < from) continue;
    const entry = byCause.get(c.cause) ?? { cause: c.cause, count: 0, by: {} };
    entry.count += 1;
    entry.by[c.by] = (entry.by[c.by] ?? 0) + 1;
    byCause.set(c.cause, entry);
  }
  return [...byCause.values()].sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause));
}

/** One lesson as the page shows it, with its effect once it has entered briefs. */
export function lessonView(
  facts: LearningFacts,
  lesson: VerificationLesson,
  now: number,
  /** The lessons briefs carry now (`briefLessons`: the project learns, at most five). */
  delivered: ReadonlySet<string>,
): VerificationLessonView {
  const entered = facts.enteredAt.get(lesson.id);
  return {
    lesson,
    inBriefs: delivered.has(lesson.id),
    briefsFrom: lesson.state === "listed" ? new Date(briefsFrom(lesson)).toISOString() : null,
    effect:
      entered && lesson.origin === "verification"
        ? lessonEffect(lesson, entered, facts.runs, facts.causes, now)
        : null,
  };
}

/** The page's view of one project's learning loop. */
export function learningView(
  facts: LearningFacts,
  factory: readonly FactoryLesson[],
  flags: { learnFromReviews: boolean; mode: boolean },
  now: number,
): VerificationLearningView {
  const delivered = new Set(briefLessons(facts.lessons, flags.learnFromReviews).map((l) => l.id));
  return {
    projectId: facts.projectId,
    learnFromReviews: flags.learnFromReviews,
    mode: flags.mode,
    lessons: facts.lessons
      .map((l) => lessonView(facts, l, now, delivered))
      .sort(
        (a, b) =>
          Number(b.inBriefs) - Number(a.inBriefs) ||
          b.lesson.lastSeenAt.localeCompare(a.lesson.lastSeenAt),
      ),
    factoryLessons: factory
      .filter((l) => l.removedAt === null)
      .map((l) => {
        const inBriefsAt = lessonInBriefsAt(l);
        return {
          id: l.id,
          text: l.text,
          times: l.times,
          createdAt: l.createdAt,
          lastSeenAt: l.lastSeenAt,
          inBriefsAt: inBriefsAt.toISOString(),
          noEffect: factoryLessonNoEffect(l, inBriefsAt.getTime()),
        };
      }),
    // A shared check is shown in the "All projects" block and in the other projects' blocks: the
    // source has nothing to file or dismiss for it.
    proposals: facts.proposals
      .filter((p) => p.kind !== "shared_check")
      .sort(
        (a, b) =>
          PROPOSAL_ORDER[a.state] - PROPOSAL_ORDER[b.state] ||
          b.createdAt.localeCompare(a.createdAt),
      ),
    corrections: correctionCounts(facts.corrections, now),
    sharedChecks: [],
  };
}
