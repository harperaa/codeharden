import { randomUUID } from "node:crypto";
import type { VerificationProposal, VerificationProposalDecision } from "@codeden/contracts";
import type { LearningFacts } from "./learning-facts";
import { adoptedIds, checkEffect, sharedCheckKey } from "./learning-shared-rules";
import { sharedCheckMessage, sharedCheckText } from "./learning-shared-texts";
import type { VerificationRecordDb } from "./record-db";

/**
 * The shared checks' steps of the across-projects pass (`docs/codeharden-verification-design.md`
 * §3.4, step 9; phase 6): a merged code check that reduced its cause becomes a shared check
 * proposal, an adopt line in a trusted issue records an adoption, an adopted issue's merge starts
 * its measure, and the other projects' PMs get the day's message. Code decides all of it; nothing
 * here writes a lesson or confirms anything for a person.
 */

/** A project, as phase 6 needs it. */
export interface SharedProject {
  id: string;
  name: string;
  archived: boolean;
}

export interface SharedLearningPorts {
  now(): Date;
  projects(): SharedProject[];
  learnFromReviews(projectId: string): boolean;
  confirmedTools(projectId: string): readonly string[];
  /** The merged pull request's link and file paths, for a shared check's example. */
  prExample(projectId: string, pr: number): Promise<{ url: string; paths: string[] } | null>;
  /** Send the project's PM a message (queued while it works); false when it has no PM session. */
  tellPm(projectId: string, text: string): Promise<boolean>;
  /** The project's issues by its trusted authors (open and closed): number and body. */
  trustedIssues(projectId: string): Promise<{ number: number; body: string }[]>;
  /** The merged pull request that resolved the issue, and when it merged; null otherwise. */
  resolved(projectId: string, issue: number): { pr: number; mergedAt: string } | null;
  log(message: string): void;
}

/** What the steps read and write through the service. */
export interface SharedPassCtx {
  db: VerificationRecordDb;
  ports: SharedLearningPorts;
  at(): string;
  facts(projectId: string): LearningFacts;
  /** Every shared check proposal, of every project, as it now stands. */
  sharedProposals(): VerificationProposal[];
  sourceName(projectId: string): string;
  /** Record a project's decision in the source proposal's `decisions` (replacing its last). */
  decideRecord(p: VerificationProposal, decision: VerificationProposalDecision): void;
}

const live = (ctx: SharedPassCtx) => ctx.ports.projects().filter((p) => !p.archived);

/** A merged code check that reduced its cause becomes one shared check proposal. */
export async function proposeShared(ctx: SharedPassCtx): Promise<void> {
  const now = ctx.ports.now().getTime();
  const shared = new Set(ctx.sharedProposals().map((p) => p.key));
  for (const project of live(ctx)) {
    const facts = ctx.facts(project.id);
    for (const check of facts.proposals) {
      if (check.kind !== "code_check" || check.state !== "merged" || check.pr === null) continue;
      const key = sharedCheckKey(check.id);
      if (shared.has(key)) continue;
      // Measured from when the record saw it merge: its proposal's last change.
      const effect = checkEffect(check, check.changedAt, facts.runs, facts.causes, now, true);
      if (effect?.verdict !== "reduces") continue;
      const example = await ctx.ports.prExample(project.id, check.pr);
      if (!example) continue;
      const at = ctx.at();
      ctx.db.append({
        projectId: project.id,
        at,
        kind: "proposal.recorded",
        payload: {
          id: randomUUID(),
          projectId: project.id,
          kind: "shared_check",
          cause: check.cause,
          area: check.area,
          key,
          ...sharedCheckText({
            sourceName: project.name,
            check,
            effect,
            example: { prNumber: check.pr, ...example },
          }),
          count: effect.after.runs,
          lostMs: null,
          fixKind: null,
          lessonId: null,
          figures: { before: effect.before.per10, after: effect.after.per10 },
          example: {
            projectId: project.id,
            prNumber: check.pr,
            url: example.url,
            paths: example.paths.slice(0, 50),
          },
          state: "open",
          issue: null,
          pr: null,
          decisions: [],
          dismissedReason: null,
          importedFrom: null,
          createdAt: at,
          changedAt: at,
        },
      });
      shared.add(key);
    }
  }
}

/** An issue by a trusted author with a proposal's adopt line records that project's adoption. */
export async function readAdoptions(ctx: SharedPassCtx): Promise<void> {
  for (const project of live(ctx)) {
    const waiting = ctx
      .sharedProposals()
      .filter(
        (p) => p.projectId !== project.id && !p.decisions.some((d) => d.projectId === project.id),
      );
    if (waiting.length === 0) continue;
    const byId = new Map(waiting.map((p) => [p.id, p]));
    for (const issue of await ctx.ports.trustedIssues(project.id)) {
      for (const id of adoptedIds(issue.body)) {
        const p = byId.get(id);
        if (!p) continue;
        byId.delete(id);
        ctx.decideRecord(p, {
          projectId: project.id,
          decision: "adopt",
          reason: "",
          issue: issue.number,
          by: "issue_line",
          at: ctx.at(),
        });
      }
    }
  }
}

/** An adoption's issue resolved by a merged pull request: measured from that merge. */
export function followAdopted(ctx: SharedPassCtx): void {
  for (const p of ctx.sharedProposals()) {
    for (const d of p.decisions) {
      if (d.decision !== "adopt" || d.issue === undefined || d.mergedAt) continue;
      const done = ctx.ports.resolved(d.projectId, d.issue);
      if (!done) continue;
      // As it is now: an earlier decision of this pass is kept.
      const now = ctx.sharedProposals().find((x) => x.id === p.id) ?? p;
      const current = now.decisions.find((x) => x.projectId === d.projectId) ?? d;
      ctx.decideRecord(now, { ...current, pr: done.pr, mergedAt: done.mergedAt });
    }
  }
}

/**
 * Every other project's PM gets the shared checks it hasn't had and hasn't decided on: one
 * message a day at most, none to the source project, nothing (and no session started) where the
 * project has no PM session.
 */
export async function deliver(ctx: SharedPassCtx): Promise<void> {
  const today = ctx.ports.now().toISOString().slice(0, 10);
  const delivered = new Map<string, { days: Set<string>; ids: Set<string> }>();
  for (const r of ctx.db.records({ kinds: ["shared_check.delivered"] })) {
    if (r.kind !== "shared_check.delivered") continue;
    const entry = delivered.get(r.projectId) ?? { days: new Set(), ids: new Set() };
    entry.days.add(r.payload.day);
    for (const id of r.payload.proposalIds) entry.ids.add(id);
    delivered.set(r.projectId, entry);
  }
  const open = ctx.sharedProposals().filter((p) => p.state === "open");
  for (const project of live(ctx)) {
    const seen = delivered.get(project.id);
    if (seen?.days.has(today)) continue;
    const items = open
      .filter(
        (p) =>
          p.projectId !== project.id &&
          !seen?.ids.has(p.id) &&
          !p.decisions.some((d) => d.projectId === project.id),
      )
      .slice(0, 50);
    if (items.length === 0) continue;
    const text = sharedCheckMessage(
      items.map((p) => ({ proposal: p, sourceName: ctx.sourceName(p.projectId) })),
    );
    if (!(await ctx.ports.tellPm(project.id, text))) continue;
    ctx.db.append({
      projectId: project.id,
      at: ctx.at(),
      kind: "shared_check.delivered",
      payload: { projectId: project.id, day: today, proposalIds: items.map((p) => p.id) },
    });
  }
}
