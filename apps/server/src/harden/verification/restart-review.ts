import type { Project } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { Admission } from "./admission";
import { isSync, ownershipOf } from "./facts";
import type { VerificationPorts } from "./ports";
import { latestPerCheck, type PrRun, type VerificationRecordDb } from "./record-db";
import { qualifies } from "./rules";
import { allowedSizeDue } from "./size-allowance";

/**
 * A review that didn't happen because no provider could take it (`reviewer-wait.ts`) starts again by itself once a provider can, so nobody has to ask for it after a usage limit
 * resets. Once per head: the record says whether it did, so a restart of the app doesn't start it
 * a second time. Only while that run is still the pull request's latest and its head is
 * unchanged; a run the mode started also needs the mode on and a pull request it still takes.
 * It is a whole new run, asked for by whoever asked for the first one.
 */

/** How long a restart that didn't happen (GitHub's answer, a draft) waits before another look. */
export const RESTART_RECHECK_MS = 10 * 60_000;

export interface RestartCtx {
  ports: VerificationPorts;
  db: VerificationRecordDb;
  admission: Admission;
  modeActive: (projectId: string) => boolean;
  /** False once a new record was started: nothing of this pass is written there. */
  live: () => boolean;
}

/**
 * The run ended without a review because no provider could take it. Never an alert run:
 * its head reads as failed until a person has looked, and a new run would set that to pending.
 */
function handedOver(db: VerificationRecordDb, run: PrRun): boolean {
  return (
    run.origin === "verification" &&
    run.trigger !== "alert" &&
    // `needs_person` before such runs ended `not_verified`.
    (run.state === "not_verified" || run.state === "needs_person") &&
    latestPerCheck(db.checks({ runId: run.id })).some(
      (c) => c.check === "review" && c.state === "fail" && c.cause === "provider_unavailable",
    )
  );
}

/** The run to start again on this head, when its latest was handed over and none was yet. */
export function restartDue(
  db: VerificationRecordDb,
  projectId: string,
  number: number,
  headSha: string | null,
): PrRun | null {
  const runs = db.runs({ projectId, prNumber: number });
  const last = runs.at(-1);
  if (!last || last.headSha !== headSha || !handedOver(db, last)) return null;
  const byId = new Map(runs.map((r) => [r.id, r]));
  const restarted = runs.some((r) => {
    if (r.headSha !== headSha || r.trigger !== "retry" || !r.previousRunId) return false;
    const before = byId.get(r.previousRunId);
    return !!before && handedOver(db, before);
  });
  return restarted ? null : last;
}

export class RestartReviews {
  /** When a due run was last tried without starting (ms), by its id. */
  private readonly tried = new Map<string, number>();

  constructor(private readonly ctx: () => RestartCtx) {}

  /** One pass over the open pull requests of every GitHub project. */
  async tick(): Promise<void> {
    const c = this.ctx();
    for (const project of c.ports.projects()) {
      if (!c.ports.github.isGithubProject(project.id)) continue;
      for (const pr of c.ports.github.openPrs(project.id)) {
        if (!c.live() || c.db.status().state !== "ok") return;
        const last = restartDue(c.db, project.id, pr.number, pr.headSha);
        // A run its size stopped before any review, which was allowed since.
        const allowed = last ? null : allowedSizeDue(c.db, project.id, pr.number, pr.headSha);
        if (last) await this.restart(c, project, last, "review");
        else if (allowed) await this.restart(c, project, allowed, "size");
      }
    }
  }

  private async restart(
    c: RestartCtx,
    project: Project,
    last: PrRun,
    why: "review" | "size",
  ): Promise<void> {
    const { ports } = c;
    const byMode = last.requestedBy.kind === "mode";
    if (byMode && !c.modeActive(project.id)) return;
    // The owner's provider and model, as admission picks with them: still nobody, still waiting.
    const author = last.prSession.sessionId ? ports.sessions.get(last.prSession.sessionId) : null;
    const pick = ports.sessions.reviewer(project.id, {
      provider: author?.provider ?? null,
      model: author?.model ?? null,
    });
    // A run its size stopped never got as far as a reviewer: it starts, and waits for one itself.
    if (why === "review" && "wait" in pick) return;
    const nowMs = ports.now().getTime();
    if (nowMs - (this.tried.get(last.id) ?? -Infinity) < RESTART_RECHECK_MS) return;
    this.tried.set(last.id, nowMs);
    try {
      const read = await ports.github.read(project.id, last.prNumber);
      if (read.state !== "open" || read.headSha !== last.headSha) return;
      const head = await ports.github.headChecks(project.id, last.headSha);
      const own = await ownershipOf(ports, project, read);
      const sync = isSync(read, head);
      const factoryItem = ports.factoryItem(project.id, last.prNumber) !== null;
      if (sync || factoryItem) return;
      if (byMode) {
        const q = qualifies({
          pr: read,
          session: own.session,
          projectId: project.id,
          defaultBranch: ports.github.repo(project.id).defaultBranch,
          factoryItem,
          sync,
          owned: own.owned,
        });
        if (!q.qualifies) return;
      }
      if (!c.live()) return;
      const outside = last.outside || !own.owned;
      const result = await c.admission.admit(project, read, {
        trigger: "retry",
        restart: true,
        requestedBy: last.requestedBy,
        previousRunId: last.id,
        outside,
        owner: outside ? null : own.session,
        // The PM session that asked for the first run gets this one's result too.
        requester:
          last.requestedBy.kind === "pm" ? (last.requestedBy.sessionId ?? null) : undefined,
      });
      if (result.kind !== "started") return;
      this.tried.delete(last.id);
      ports.log(
        `verification: #${last.prNumber}: ${why === "size" ? "its size is allowed now" : "a provider can review again"}, so it starts again`,
      );
    } catch (error) {
      ports.log(`verification: #${last.prNumber}: start again: ${errorMessage(error)}`);
    }
  }
}
