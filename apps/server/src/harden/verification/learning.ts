import { randomUUID } from "node:crypto";
import {
  AGENTS_MD_REDUCES_DAYS,
  type FactoryLesson,
  type VerificationIncomingSharedCheck,
  type VerificationLearningView,
  type VerificationLesson,
  type VerificationLessonAction,
  type VerificationProposal,
} from "@codeden/contracts";
import { badRequest, conflict, errorMessage, notFound } from "../../services/errors";
import { type LearningFacts, learningView, readFacts } from "./learning-facts";
import {
  agentsMdProposal,
  codeCheckProposals,
  type ProposalDraft,
  processFixProposals,
  retiredLessonProposal,
} from "./learning-proposals";
import {
  briefLessons,
  IN_BRIEF_STATES,
  lessonAfterRuns,
  lessonEffect,
  promotable,
  reducedForDays,
} from "./learning-rules";
import type { VerificationRecordDb } from "./record-db";

/**
 * The learning loop (`docs/codeharden-verification-design.md` §3.4, phase 5). A pass, on the
 * verification tick, does what code decides: a listed lesson enters briefs after its day (only
 * from the project's own trusted work, only while the project learns from reviews); a lesson in
 * briefs is measured and retired when it has no effect; repeated causes, retired lessons, repeated
 * process causes and lessons that worked for 60 days are proposed; a filed proposal whose issue a
 * merged pull request closed is marked merged, and its lessons leave the briefs. A person files or
 * dismisses proposals, retires and restores lessons, and forgets factory lessons. Every change is
 * a record appended (`lesson.changed`, `proposal.recorded`, `proposal.changed`); nothing is
 * rewritten.
 */

/** What the learning loop needs from the rest of the app. */
export interface LearningPorts {
  now(): Date;
  /** Every project's id. */
  projectIds(): string[];
  /** The factory's "Learn from reviews" for the project. */
  learnFromReviews(projectId: string): boolean;
  /** Verification mode is on and the project is a factory. */
  modeActive(projectId: string): boolean;
  /** The outside review tools confirmed for the project now (Verification settings). */
  confirmedTools(projectId: string): readonly string[];
  /** The factory's lessons of the project, forgotten ones included. */
  factoryLessons(projectId: string): FactoryLesson[];
  /** The factory's own `forgetLesson`, through `s.factory.ctx`. */
  forgetFactoryLesson(projectId: string, lessonId: string): void;
  /** Open an issue in the project's repository; its number. */
  createIssue(projectId: string, issue: { title: string; body: string }): Promise<number>;
  /**
   * The merged pull request that resolved the issue: only once GitHub closed the issue as
   * completed with that pull request's merge (`resolvingPr`); null otherwise.
   */
  mergedPrClosing(projectId: string, issue: number): number | null;
  /** Shared check proposals from other projects, for the project's view (phase 6). */
  sharedChecks?(projectId: string): VerificationIncomingSharedCheck[];
  log(message: string): void;
}

export class LearningService {
  /** Proposals being filed now: a second click while one is in flight files nothing. */
  private readonly filing = new Set<string>();
  /**
   * Issues GitHub opened whose recording failed, by proposal: the next File records the same
   * issue instead of opening a second one. Held in memory, so a restart in between forgets it.
   */
  private readonly created = new Map<string, number>();

  constructor(
    private readonly db: VerificationRecordDb,
    private readonly ports: LearningPorts,
  ) {}

  /** The project's facts, outside findings only from the tools confirmed now. */
  private facts(projectId: string): LearningFacts {
    return readFacts(this.db, projectId, this.ports.confirmedTools(projectId));
  }

  private at(): string {
    return this.ports.now().toISOString();
  }

  /** The verification lessons a brief or system prompt carries now (texts, newest first). */
  briefLessonTexts(projectId: string): string[] {
    if (this.db.status().state !== "ok") return [];
    const learn = this.ports.learnFromReviews(projectId);
    return briefLessons(this.db.lessons(projectId), learn).map((l) => l.text);
  }

  /** One pass over every project; a project that fails is logged and the others go on. */
  pass(): void {
    if (this.db.status().state !== "ok") return;
    for (const projectId of this.ports.projectIds()) {
      try {
        this.passProject(projectId);
      } catch (error) {
        this.ports.log(`verification: learning pass for ${projectId}: ${errorMessage(error)}`);
      }
    }
  }

  /** One project's pass (see the class comment). */
  passProject(projectId: string): void {
    const now = this.ports.now().getTime();
    const learn = this.ports.learnFromReviews(projectId);
    let facts = this.facts(projectId);
    if (facts.lessons.length === 0 && facts.runs.length === 0 && facts.proposals.length === 0) {
      return;
    }
    const own = new Set(
      facts.runs.filter((r) => r.origin === "verification" && !r.outside).map((r) => r.id),
    );
    for (const lesson of facts.lessons) {
      if (promotable(lesson, now, learn, (id) => own.has(id)))
        this.changeLesson(lesson, "in_briefs");
    }
    facts = this.facts(projectId);
    const drafts: ProposalDraft[] = [];
    // Lessons are judged only while briefs deliver them: nothing while the project doesn't learn
    // from reviews, and only the lessons the brief carries now (at most five). The record doesn't
    // say which lessons a brief carried in the past, so a lesson carried now is judged over its
    // whole time in briefs.
    const delivered = new Set(briefLessons(facts.lessons, learn).map((l) => l.id));
    for (const lesson of facts.lessons) {
      const entered = facts.enteredAt.get(lesson.id);
      if (!entered || lesson.origin !== "verification" || !delivered.has(lesson.id)) continue;
      const effect = lessonEffect(lesson, entered, facts.runs, facts.causes, now);
      if (!effect) continue;
      // Only a lesson code put in briefs is retired by code; a person's restore stands.
      if (lesson.state === "in_briefs" && effect.verdict === "no_effect") {
        // Its replacement first: if retiring fails, the next pass retires it and finds the
        // proposal already there (one per lesson); the other way round, it would be lost.
        const draft = retiredLessonProposal(
          lesson,
          effect,
          facts.failures,
          facts.corrections,
          facts.proposals,
          lessonAfterRuns(lesson, entered, facts.runs, now),
        );
        if (draft) this.recordProposal(draft);
        this.changeLesson(lesson, "retired");
        continue;
      }
      if (
        IN_BRIEF_STATES.has(lesson.state) &&
        reducedForDays(lesson, entered, facts.runs, facts.causes, now, AGENTS_MD_REDUCES_DAYS)
      ) {
        const draft = agentsMdProposal(lesson, effect, facts.proposals);
        if (draft) drafts.push(draft);
      }
    }
    drafts.push(
      ...codeCheckProposals(projectId, facts.failures, facts.corrections, facts.proposals, now),
      ...processFixProposals(projectId, facts.process, facts.proposals, now),
    );
    for (const draft of drafts) this.recordProposal(draft);
    this.followFiled(this.facts(projectId));
  }

  private changeLesson(
    lesson: VerificationLesson,
    state: VerificationLesson["state"],
    extra: Partial<VerificationLesson> = {},
  ): VerificationLesson {
    const at = this.at();
    const changed = { ...lesson, ...extra, state, changedAt: at };
    this.db.append({ projectId: lesson.projectId, at, kind: "lesson.changed", payload: changed });
    return changed;
  }

  private recordProposal(draft: ProposalDraft): void {
    const at = this.at();
    const payload: VerificationProposal = {
      ...draft,
      id: randomUUID(),
      state: "open",
      issue: null,
      pr: null,
      decisions: [],
      dismissedReason: null,
      importedFrom: null,
      createdAt: at,
      changedAt: at,
    };
    this.db.append({ projectId: draft.projectId, at, kind: "proposal.recorded", payload });
  }

  private changeProposal(p: VerificationProposal, change: Partial<VerificationProposal>): void {
    const at = this.at();
    this.db.append({
      projectId: p.projectId,
      at,
      kind: "proposal.changed",
      payload: { ...p, ...change, changedAt: at },
    });
  }

  /**
   * A filed proposal whose issue a merged pull request closed is merged; the lessons it concerns
   * leave the briefs: an `AGENTS.md` line's lesson is `in_repository`, a code check's lessons
   * (its own, or those of its cause and area) are `replaced_by_check`.
   */
  private followFiled(facts: LearningFacts): void {
    // Each lesson as it is now: two proposals merged in one pass that concern the same lesson see
    // the first one's change, and the second leaves it as the first made it.
    const lessons = new Map(facts.lessons.map((l) => [l.id, l]));
    const open = (l: VerificationLesson) =>
      ["listed", "in_briefs", "restored", "retired"].includes(l.state);
    const change = (lesson: VerificationLesson, state: VerificationLesson["state"], extra = {}) => {
      if (open(lesson)) lessons.set(lesson.id, this.changeLesson(lesson, state, extra));
    };
    for (const p of facts.proposals) {
      if (p.state !== "filed" || p.issue === null) continue;
      const pr = this.ports.mergedPrClosing(p.projectId, p.issue);
      if (pr === null) continue;
      // The lessons first, the proposal last: a pass that stops between them leaves the proposal
      // filed, so the next one finishes the lessons it didn't reach (those done are skipped).
      const replacedBy = { issue: p.issue, pr };
      if (p.kind === "agents_md_line") {
        const lesson = p.lessonId ? lessons.get(p.lessonId) : undefined;
        if (lesson) change(lesson, "in_repository", { replacedBy });
      } else if (p.kind === "code_check") {
        for (const lesson of [...lessons.values()]) {
          const related = p.lessonId
            ? lesson.id === p.lessonId
            : lesson.origin === "verification" &&
              lesson.cause === p.cause &&
              lesson.area === p.area;
          if (related) change(lesson, "replaced_by_check", { replacedBy });
        }
      }
      this.changeProposal(p, { state: "merged", pr });
    }
  }

  /** The page's view of one project, with the shared checks other projects offer it (phase 6). */
  view(projectId: string): VerificationLearningView {
    const view = learningView(
      this.facts(projectId),
      this.ports.factoryLessons(projectId),
      {
        learnFromReviews: this.ports.learnFromReviews(projectId),
        mode: this.ports.modeActive(projectId),
      },
      this.ports.now().getTime(),
    );
    return { ...view, sharedChecks: this.ports.sharedChecks?.(projectId) ?? [] };
  }

  /**
   * A person's action on a lesson: retire one in briefs (or still listed), restore a retired one,
   * or forget a factory lesson. Forget first records a copy of the factory lesson in this record
   * (`forgotten_in_factory`), then calls the factory's own Forget, which is final there.
   */
  lessonAction(
    projectId: string,
    lessonId: string,
    action: VerificationLessonAction,
  ): VerificationLearningView {
    if (action === "forget") {
      this.forgetFactory(projectId, lessonId);
      return this.view(projectId);
    }
    const lesson = this.db.lessons(projectId).find((l) => l.id === lessonId);
    if (lesson?.origin !== "verification") {
      throw notFound("No such verification lesson", "lesson_not_found");
    }
    if (action === "retire") {
      if (!["listed", "in_briefs", "restored"].includes(lesson.state)) {
        throw conflict(`A ${lesson.state} lesson can't be retired`, "lesson_not_retirable");
      }
      this.changeLesson(lesson, "retired");
    } else {
      if (lesson.state !== "retired") {
        throw conflict("Only a retired lesson can be restored", "lesson_not_retired");
      }
      this.changeLesson(lesson, "restored");
    }
    return this.view(projectId);
  }

  private forgetFactory(projectId: string, lessonId: string): void {
    const lesson = this.ports.factoryLessons(projectId).find((l) => l.id === lessonId);
    if (!lesson) throw notFound("No such factory lesson", "lesson_not_found");
    const id = `factory-${lesson.id}`;
    if (!this.db.lessons(projectId).some((l) => l.id === id)) {
      const at = this.at();
      this.db.append({
        projectId,
        at,
        kind: "lesson.recorded",
        payload: {
          id,
          projectId,
          origin: "factory",
          text: lesson.text,
          key: lesson.key,
          cause: null,
          area: null,
          runId: null,
          prNumber: lesson.prNumber,
          reviewerProvider: lesson.reviewerProvider,
          times: lesson.times,
          state: "forgotten_in_factory",
          createdAt: lesson.createdAt,
          lastSeenAt: lesson.lastSeenAt,
          changedAt: at,
          replacedBy: null,
          importedFrom: null,
        },
      });
    }
    this.ports.forgetFactoryLesson(projectId, lessonId);
  }

  /**
   * A person's action on a proposal: file it as an issue in the project's repository (its text is
   * code's), or dismiss it with a reason. Only an open proposal can be either.
   */
  async proposalAction(
    projectId: string,
    proposalId: string,
    action: "file" | "dismiss",
    reason: string | undefined,
  ): Promise<VerificationLearningView> {
    const p = this.facts(projectId).proposals.find((x) => x.id === proposalId);
    // A shared check isn't filed or dismissed by its source: other projects decide on it.
    if (!p || p.kind === "shared_check") throw notFound("No such proposal", "proposal_not_found");
    if (p.state !== "open") throw conflict(`The proposal is ${p.state}`, "proposal_not_open");
    // Neither action while a File is in flight: a dismissal then would be overwritten as filed.
    if (this.filing.has(p.id)) throw conflict("The proposal is being filed", "proposal_filing");
    if (action === "dismiss") {
      if (!reason) throw badRequest("A dismissal needs a reason", "reason_required");
      // GitHub opened its issue and recording it failed: File again records that issue; a
      // dismissal would leave it unlinked. (A File that failed before an issue existed left
      // nothing here, so Dismiss is open again.)
      const opened = this.created.get(p.id);
      if (opened !== undefined) {
        throw conflict(
          `Issue #${opened} was opened for this proposal; File it again to record it`,
          "proposal_issue_unrecorded",
        );
      }
      this.changeProposal(p, { state: "dismissed", dismissedReason: reason });
      return this.view(projectId);
    }
    this.filing.add(p.id);
    try {
      // An issue GitHub already opened for it whose recording failed is recorded, not opened again.
      const issue =
        this.created.get(p.id) ??
        (await this.ports.createIssue(projectId, { title: p.title, body: p.text }));
      this.created.set(p.id, issue);
      // The issue exists whatever happened meanwhile: recorded on the proposal as it now is.
      const now = this.facts(projectId).proposals.find((x) => x.id === p.id) ?? p;
      this.changeProposal(now, { state: "filed", issue, dismissedReason: null });
      this.created.delete(p.id);
    } finally {
      this.filing.delete(p.id);
    }
    return this.view(projectId);
  }
}
