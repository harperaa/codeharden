import { randomUUID } from "node:crypto";
import {
  cleanLessons,
  lessonKey,
  type VerificationGlobalLesson,
  type VerificationGlobalLessonAction,
  type VerificationIncomingSharedCheck,
  type VerificationLessonEffect,
  type VerificationProposal,
  type VerificationProposalDecision,
  type VerificationSharedCheckDecisionBody,
  type VerificationSharedView,
} from "@codeden/contracts";
import { badRequest, conflict, errorMessage, notFound } from "../../services/errors";
import { type LearningFacts, readFacts } from "./learning-facts";
import { briefLessons, lessonEffect } from "./learning-rules";
import {
  deliver,
  followAdopted,
  proposeShared,
  readAdoptions,
  type SharedLearningPorts,
  type SharedPassCtx,
} from "./learning-shared-pass";
import {
  adoptionCounts,
  checkEffect,
  globalLessonEffect,
  globalLessonsFor,
  isSourceProject,
  type ShareFacts,
  shareCandidates,
  withGlobalLessons,
} from "./learning-shared-rules";
import type { VerificationRecordDb } from "./record-db";

/**
 * Lessons and code checks across projects (`docs/codeharden-verification-design.md` §3.4, steps 8
 * and 9; phase 6). A person on this computer confirms a global lesson; code never does. A merged
 * code check that reduced its cause becomes a shared check proposal, written by code, delivered to
 * every other project's PM as one message a day at most. The PM gets no tool for it: it adopts by
 * filing its project's own issue with the adopt line, which code reads from issues by the
 * project's trusted authors, and a person records a decline (or an adoption) on the page.
 */

export type { SharedLearningPorts, SharedProject } from "./learning-shared-pass";

export class SharedLearningService {
  constructor(
    private readonly db: VerificationRecordDb,
    private readonly ports: SharedLearningPorts,
  ) {}

  private at(): string {
    return this.ports.now().toISOString();
  }

  private ok(): boolean {
    return this.db.status().state === "ok";
  }

  private facts(projectId: string): LearningFacts {
    return readFacts(this.db, projectId, this.ports.confirmedTools(projectId));
  }

  private name(projectId: string): { name: string; archived: boolean } {
    const p = this.ports.projects().find((x) => x.id === projectId);
    return p ? { name: p.name, archived: p.archived } : { name: projectId, archived: true };
  }

  /** Every shared check proposal, of every project, as it now stands. */
  private sharedProposals(): VerificationProposal[] {
    const latest = new Map<string, VerificationProposal>();
    for (const r of this.db.records({ kinds: ["proposal.recorded", "proposal.changed"] })) {
      if (r.kind !== "proposal.recorded" && r.kind !== "proposal.changed") continue;
      if (r.payload.kind === "shared_check") latest.set(r.payload.id, r.payload);
    }
    return [...latest.values()];
  }

  /** Global lessons in briefs of this project now (texts), after its own lessons. */
  briefTexts(projectId: string, own: readonly string[]): string[] {
    if (!this.ok()) return [...own];
    const learn = this.ports.learnFromReviews(projectId);
    const globals = globalLessonsFor(this.db.globalLessons(), projectId, learn);
    return withGlobalLessons(
      own,
      globals.map((g) => g.text),
    );
  }

  /** The global lessons the project's briefs carry now, by id (within the cap, after its own). */
  private carried(projectId: string, facts: LearningFacts): Map<string, VerificationGlobalLesson> {
    const learn = this.ports.learnFromReviews(projectId);
    const own = briefLessons(facts.lessons, learn).map((l) => l.text);
    const globals = globalLessonsFor(this.db.globalLessons(), projectId, learn);
    const texts = new Set(
      withGlobalLessons(
        own,
        globals.map((g) => g.text),
      )
        .slice(own.length)
        .map(lessonKey),
    );
    return new Map(globals.filter((g) => texts.has(lessonKey(g.text))).map((g) => [g.id, g]));
  }

  /** The candidates, computed now from every project's record. */
  private candidates(now: number) {
    const projects: ShareFacts[] = this.ports
      .projects()
      .filter((p) => !p.archived)
      .map((p) => {
        const facts = this.facts(p.id);
        const effects = new Map<string, VerificationLessonEffect>();
        for (const l of facts.lessons) {
          const entered = facts.enteredAt.get(l.id);
          const effect = entered && lessonEffect(l, entered, facts.runs, facts.causes, now);
          if (effect) effects.set(l.id, effect);
        }
        return { projectId: p.id, lessons: facts.lessons, effects, failures: facts.failures };
      });
    return shareCandidates(projects, this.db.globalLessons(), now);
  }

  /** The "All projects" block's Shared lines. */
  view(): VerificationSharedView {
    if (!this.ok()) return { candidates: [], lessons: [], checks: [] };
    const now = this.ports.now().getTime();
    const projects = this.ports.projects().filter((p) => !p.archived);
    const facts = new Map(projects.map((p) => [p.id, this.facts(p.id)]));
    const carried = new Map(
      projects.map((p) => [p.id, this.carried(p.id, facts.get(p.id) as LearningFacts)]),
    );
    const lessons = this.db.globalLessons().map((g) => ({
      lesson: g,
      projects: projects.map((p) => {
        const f = facts.get(p.id) as LearningFacts;
        const source = isSourceProject(g, p.id);
        return {
          projectId: p.id,
          source,
          inBriefs: carried.get(p.id)?.has(g.id) ?? false,
          retired: g.retiredIn.includes(p.id),
          effect: source ? null : globalLessonEffect(g, p.id, f.runs, f.causes, now),
        };
      }),
    }));
    const checks = this.sharedProposals().map((proposal) => ({
      proposal,
      sourceName: this.name(proposal.projectId).name,
      ...adoptionCounts(proposal, (id) => this.adoptedEffect(proposal, id)?.verdict === "reduces"),
    }));
    return { candidates: this.candidates(now), lessons, checks };
  }

  /** An adopted check's effect in the adopting project, once its pull request merged. */
  private adoptedEffect(p: VerificationProposal, projectId: string, facts?: LearningFacts) {
    const d = p.decisions.find((x) => x.projectId === projectId && x.decision === "adopt");
    if (!d?.mergedAt) return null;
    const f = facts ?? this.facts(projectId);
    return checkEffect(p, d.mergedAt, f.runs, f.causes, this.ports.now().getTime(), false);
  }

  /** This project's "Proposed checks" from other projects, newest first. */
  incoming(projectId: string): VerificationIncomingSharedCheck[] {
    if (!this.ok()) return [];
    const facts = this.facts(projectId);
    return this.sharedProposals()
      .filter((p) => p.projectId !== projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((proposal) => {
        const source = this.name(proposal.projectId);
        return {
          proposal,
          sourceName: source.name,
          sourceArchived: source.archived,
          decision: proposal.decisions.find((d) => d.projectId === projectId) ?? null,
          effect: this.adoptedEffect(proposal, projectId, facts),
        };
      });
  }

  /**
   * A person confirms a candidate for all projects, with its text as they read and edited it. Only
   * a candidate the rule offers now can be confirmed; the text is cleaned as a reviewer's lesson.
   */
  confirm(candidateKey: string, text: string): VerificationSharedView {
    const candidate = this.candidates(this.ports.now().getTime()).find(
      (c) => c.key === candidateKey,
    );
    if (!candidate) throw notFound("Not offered for all projects now", "candidate_not_found");
    const [clean] = cleanLessons([text]);
    if (!clean) throw badRequest("The lesson's text is empty or not allowed", "bad_text");
    const key = lessonKey(clean);
    if (this.db.globalLessons().some((g) => g.state === "active" && g.key === key)) {
      throw conflict("That lesson is already used in all projects", "global_lesson_exists");
    }
    const at = this.at();
    this.db.append({
      projectId: candidate.sourceProjectId,
      at,
      kind: "global_lesson.recorded",
      payload: {
        id: randomUUID(),
        text: clean,
        key,
        cause: candidate.cause,
        area: candidate.area,
        basis: candidate.basis,
        source: { projectId: candidate.sourceProjectId, lessonId: candidate.lessonId },
        state: "active",
        retiredIn: [],
        restoredIn: [],
        confirmedAt: at,
        changedAt: at,
        importedFrom: null,
      },
    });
    return this.view();
  }

  private changeGlobal(g: VerificationGlobalLesson, change: Partial<VerificationGlobalLesson>) {
    const at = this.at();
    this.db.append({
      projectId: g.source.projectId,
      at,
      kind: "global_lesson.changed",
      payload: { ...g, ...change, changedAt: at },
    });
  }

  /** A person retires or restores a global lesson in one project, or withdraws it everywhere. */
  lessonAction(
    id: string,
    action: VerificationGlobalLessonAction,
    projectId: string | undefined,
  ): VerificationSharedView {
    const g = this.db.globalLessons().find((x) => x.id === id);
    if (!g) throw notFound("No such global lesson", "lesson_not_found");
    if (g.state !== "active") throw conflict("The lesson was withdrawn", "lesson_withdrawn");
    if (action === "withdraw") {
      this.changeGlobal(g, { state: "withdrawn" });
      return this.view();
    }
    if (!projectId) throw badRequest("Name the project", "project_required");
    if (isSourceProject(g, projectId)) {
      throw conflict("The source project carries its own lesson", "source_project");
    }
    const retired = g.retiredIn.includes(projectId);
    if (action === "retire") {
      if (retired) throw conflict("Already retired in that project", "lesson_not_retirable");
      this.changeGlobal(g, {
        retiredIn: [...g.retiredIn, projectId],
        restoredIn: g.restoredIn.filter((x) => x !== projectId),
      });
    } else {
      if (!retired) throw conflict("Not retired in that project", "lesson_not_retired");
      this.changeGlobal(g, {
        retiredIn: g.retiredIn.filter((x) => x !== projectId),
        restoredIn: [...new Set([...g.restoredIn, projectId])],
      });
    }
    return this.view();
  }

  /** Record a project's decision on a shared check, in the source proposal's `decisions`. */
  private decideRecord(p: VerificationProposal, decision: VerificationProposalDecision) {
    const at = this.at();
    this.db.append({
      projectId: p.projectId,
      at,
      kind: "proposal.changed",
      payload: {
        ...p,
        decisions: [...p.decisions.filter((d) => d.projectId !== decision.projectId), decision],
        changedAt: at,
      },
    });
  }

  /** A person records this project's decision: adopt with its own issue, or decline with why. */
  decide(projectId: string, proposalId: string, body: VerificationSharedCheckDecisionBody): void {
    const p = this.sharedProposals().find((x) => x.id === proposalId);
    if (!p) throw notFound("No such shared check", "proposal_not_found");
    if (p.projectId === projectId) {
      throw conflict("A project doesn't decide on its own shared check", "source_project");
    }
    if (body.decision === "decline" && body.reason === "") {
      throw badRequest("A decline needs a reason", "reason_required");
    }
    if (body.decision === "adopt" && body.issue === undefined) {
      throw badRequest("An adoption names the project's own issue", "issue_required");
    }
    this.decideRecord(p, {
      projectId,
      decision: body.decision,
      reason: body.reason,
      ...(body.decision === "adopt" ? { issue: body.issue } : {}),
      ...(body.changes ? { changes: body.changes } : {}),
      by: "person",
      at: this.at(),
    });
  }

  /** One pass over every project; each step is logged on failure and the others go on. */
  async pass(): Promise<void> {
    if (!this.ok()) return;
    const ctx: SharedPassCtx = {
      db: this.db,
      ports: this.ports,
      at: () => this.at(),
      facts: (id) => this.facts(id),
      sharedProposals: () => this.sharedProposals(),
      sourceName: (id) => this.name(id).name,
      decideRecord: (p, d) => this.decideRecord(p, d),
    };
    const steps: [string, () => Promise<void> | void][] = [
      ["global lessons", () => this.retireGlobals()],
      ["shared checks", () => proposeShared(ctx)],
      ["adoptions", () => readAdoptions(ctx)],
      ["adopted merges", () => followAdopted(ctx)],
      ["delivery", () => deliver(ctx)],
    ];
    for (const [what, step] of steps) {
      try {
        await step();
      } catch (error) {
        this.ports.log(`verification: shared ${what}: ${errorMessage(error)}`);
      }
    }
  }

  /**
   * A global lesson with no effect in a project is retired there by code, while that project's
   * briefs carry it; a person's restore in a project stands.
   */
  private retireGlobals(): void {
    const now = this.ports.now().getTime();
    for (const p of this.ports.projects().filter((x) => !x.archived)) {
      if (globalLessonsFor(this.db.globalLessons(), p.id, true).length === 0) continue;
      const facts = this.facts(p.id);
      // Judged only while the project's briefs carry it, as a project's own lesson.
      for (const g of this.carried(p.id, facts).values()) {
        if (g.restoredIn.includes(p.id)) continue;
        const effect = globalLessonEffect(g, p.id, facts.runs, facts.causes, now);
        if (effect.verdict !== "no_effect") continue;
        const current = this.db.globalLessons().find((x) => x.id === g.id) ?? g;
        this.changeGlobal(current, { retiredIn: [...new Set([...current.retiredIn, p.id])] });
      }
    }
  }
}
