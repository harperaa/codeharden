import { existsSync } from "node:fs";
import type { Project } from "@codeden/contracts";
import { type ActiveRun, newActive, REVIEW_WORK_KEY_PREFIX } from "./active-run";
import type { VerificationPorts } from "./ports";
import { latestPerCheck, type VerificationRecordDb } from "./record-db";
import { storedReviews } from "./review-plan";
import type { RunEnd } from "./run-end";
import type { VerificationSettingsStore } from "./settings";

/** Session statuses that can't take a reviewer's work again. */
const ENDED = new Set(["completed", "failed", "stopped"]);

/** Why an outside run ends after a restart instead of going on. */
export const OUTSIDE_NOT_RESUMED =
  "the app restarted during an outside pull request's verification; it isn't resumed, ask for it again";

/**
 * After a restart (`docs/codeharden-verification-design.md` §3.1): every `running` run of a
 * project's own pull request is picked up again, its reviewer found by work key (its verdict was
 * in memory, so an idle reviewer is nudged to submit again). An outside run is never resumed,
 * whether or not its reviewer had started: the run's own `outside` flag decides (a read-only
 * reviewer is a second sign), its reviewer is stopped, and it ends `error`, which tells the PM
 * that asked. So no brief can reach a reviewer whose sandbox wasn't confirmed again.
 */
export async function resumeRuns(ctx: {
  ports: VerificationPorts;
  db: VerificationRecordDb;
  settings: VerificationSettingsStore;
  end: RunEnd;
  active: Map<string, ActiveRun>;
  project: (id: string) => Project | null;
}): Promise<void> {
  const { ports, db } = ctx;
  // Opened on first use only (design §6): a home that never verified anything gets no file.
  if (!existsSync(db.file) || db.status().state !== "ok") return;
  for (const run of db.runs().filter((r) => r.state === "running")) {
    const project = ctx.project(run.projectId);
    if (!project || ctx.active.has(run.id)) continue;
    const reviewer = ports.sessions.byWorkKey(run.projectId, `${REVIEW_WORK_KEY_PREFIX}${run.id}`);
    const outside = run.outside || reviewer?.autonomy === "read_only";
    const owner =
      !outside && run.prSession.sessionId ? ports.sessions.get(run.prSession.sessionId) : null;
    const a = newActive(run, project, ctx.settings.project(run.projectId), {
      outside,
      owner,
      // The request's PM; a request that had joined a mode run wasn't recorded and isn't told.
      requesters: run.requestedBy.kind === "pm" ? [run.requestedBy.sessionId ?? null] : [],
      // Read again from GitHub on the run's first step.
      baseBranch: ports.github.repo(run.projectId).defaultBranch,
      nowMs: Date.parse(run.startedAt),
    });
    // As when it started (`admission.ts`): without CI names its head shows whether there is CI.
    if (!a.settings.ciChecks?.names.length) ctx.end.status.noCi(run);
    if (outside) {
      if (reviewer) await ports.sessions.stop(reviewer.id).catch(() => undefined);
      await ctx.end.finish(a, "error", OUTSIDE_NOT_RESUMED, []);
      continue;
    }
    // Only a reviewer that can still work is picked up again; one that had stopped (a stall
    // replaced, a failed start) leaves the run without one, and the next pass starts a new one.
    if (reviewer && !reviewer.archivedAt && !ENDED.has(reviewer.status)) {
      a.reviewer = { sessionId: reviewer.id, briefSent: true, idleSinceMs: null, nudged: false };
      a.run.reviewerUsed ??= { provider: reviewer.provider, model: reviewer.model, effort: null };
    }
    // Each check's last recorded result, so an unchanged one isn't recorded again.
    for (const c of latestPerCheck(db.checks({ runId: run.id }))) a.recorded.set(c.check, c.state);
    // The findings the reviewer had recorded, so a fix round still carries them. Only our
    // reviewer's: an outside tool's text never reaches a prompt.
    a.findings = db
      .findings({ projectId: run.projectId, prNumber: run.prNumber })
      .filter((f) => f.runId === run.id && f.source === "reviewer");
    // A verdict this run's reviewer submitted is stored (phase 4) and used as given, so its
    // reviewer isn't asked again (it is stopped with the run). It stands only while the diff it
    // judged is the pull request's: the driver checks that against GitHub's diff key and, when it
    // isn't, drops it, and the review goes on as before the restart.
    // A run whose review covered only the commits since an earlier one isn't a full run, after a
    // restart as before it. The brief a resumed reviewer got isn't stored: when an earlier review
    // of another head exists it may have been a delta one, and unknown counts as not full. The
    // same reviewer answers if a stored verdict is dropped, so `full` stays as set here.
    const reviews = storedReviews(db, run.projectId, run.prNumber);
    const stored = reviews.findLast((r) => r.runId === run.id);
    if (stored) {
      a.verdict = stored.verdict;
      a.storedVerdictDiffKey = stored.diffKey;
      if (stored.scope === "delta") a.run = { ...a.run, full: false };
    } else if (a.reviewer && reviews.some((r) => r.headSha !== run.headSha)) {
      a.run = { ...a.run, full: false };
    }
    ctx.active.set(run.id, a);
  }
}
