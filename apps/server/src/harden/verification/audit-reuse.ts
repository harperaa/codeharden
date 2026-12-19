import { createHash, randomUUID } from "node:crypto";
import {
  VERIFICATION_AUDIT_DETAIL_MAX,
  VERIFICATION_AUDIT_REUSE_MS,
  type VerificationAudit,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { DependencyBlob } from "./audit-head";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";
import { CHECK_VERSION } from "./recorder";

/**
 * The audit, with audit reuse (phase 4b; `docs/codeharden-verification-design.md` §3.2, the reuse
 * table's `security` audit row, and "Reuse can make a result red sooner; it never makes it
 * green"). The audit always runs on the run's own head, in a checkout made for it. Before it
 * starts, the head's input key (the dependency files' blob ids and the command) is looked up:
 * when the newest audit stored with that key failed less than 24 hours ago, that failure is the
 * run's first result, so `security` fails without waiting for the audit. The audit's own result
 * replaces it as soon as it is in, so only a result on this head can pass `security`; a stored
 * pass is never reused.
 */

/** Raised whenever this rule changes what a stored audit means. */
export const AUDIT_REUSE_VERSION = 1;

/** `inputKey = sha256(check, checkVersion, reuse version, command, dependency files and blobs)`. */
export function auditInputKey(command: string, blobs: readonly DependencyBlob[]): string {
  const files = [...blobs]
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
    .map((b) => [b.path, b.blob]);
  return createHash("sha256")
    .update(JSON.stringify(["audit", CHECK_VERSION, AUDIT_REUSE_VERSION, command.trim(), files]))
    .digest("hex");
}

/**
 * The stored audit a run with `inputKey` may start from: the newest one stored with that key,
 * only when it failed and is under 24 hours old. A newer pass with the same key means nothing is
 * reused, and so does a stored time in the future (the clock moved back).
 */
export function reusableAudit(
  stored: readonly VerificationAudit[],
  inputKey: string,
  nowMs: number,
): VerificationAudit | null {
  const newest = stored
    .filter((s) => s.inputKey === inputKey)
    .reduce<VerificationAudit | null>((best, s) => (!best || s.at >= best.at ? s : best), null);
  if (!newest || newest.ok) return null;
  const age = nowMs - Date.parse(newest.at);
  return age >= 0 && age < VERIFICATION_AUDIT_REUSE_MS ? newest : null;
}

/**
 * Whether an audit result says something about the dependency files: one that timed out, whose
 * tool isn't installed, or that had no command (`runAudit`'s own words) is never stored, so it is
 * never reused.
 */
export function judgedDependencies(detail: string): boolean {
  return !(
    detail === "the audit timed out" ||
    detail === "no audit command" ||
    / is not installed$/.test(detail)
  );
}

/** The detail of a reused failure: the stored one, and where it came from. */
export function reusedDetail(from: VerificationAudit, nowMs: number): string {
  const hours = Math.max(0, Math.floor((nowMs - Date.parse(from.at)) / 3_600_000));
  const age = hours < 1 ? "under an hour" : `${hours} h`;
  const where = `reused from the audit of ${from.headSha.slice(0, 7)} ${age} ago, with the same dependency files; the audit runs again on this head`;
  // The stored detail is shortened first, so where it came from is always said.
  return `${from.detail.slice(0, 250)} (${where})`.slice(0, VERIFICATION_AUDIT_DETAIL_MAX);
}

/** Runs the audit of a run's head, starting from a reusable failure when there is one. */
export class AuditStep {
  constructor(
    private readonly ports: VerificationPorts,
    private readonly db: VerificationRecordDb,
  ) {}

  /** Start the head's audit once; skipped for an outside pull request (nothing of it runs here). */
  kick(a: ActiveRun, command: string | null): void {
    const done = a.audit !== null && a.auditReused === null;
    if (!command || done || a.auditRunning || a.auditSkipped) return;
    if (a.outside) {
      a.auditSkipped = "an outside pull request: its dependencies aren't installed here";
      return;
    }
    a.auditRunning = true;
    void this.run(a, command)
      .catch((error: unknown) => {
        a.audit = { ok: false, detail: errorMessage(error) };
        a.auditReused = null;
      })
      .finally(() => {
        a.auditRunning = false;
      });
  }

  private async run(a: ActiveRun, command: string): Promise<void> {
    const { run } = a;
    let key = await this.key(run.projectId, run.headSha, command);
    a.auditKey = key;
    const nowMs = this.ports.now().getTime();
    const from = key && !a.ended ? reusableAudit(this.stored(run.projectId), key, nowMs) : null;
    if (key && from) {
      a.audit = { ok: false, detail: reusedDetail(from, nowMs) };
      a.auditReused = { fromRunId: from.runId, inputKey: key };
      this.ports.log(
        `verification: #${run.prNumber}: the audit of ${from.headSha.slice(0, 7)} failed on the same dependency files; reused until this head's audit is in`,
      );
    }
    const result = await this.ports.auditHead(command, run.projectId, run.headSha);
    if ("skipped" in result) {
      // No audit here: `security` is judged as for any skipped audit, never from a stored one.
      a.auditSkipped = result.skipped;
      a.audit = null;
      a.auditReused = null;
      return;
    }
    a.audit = result;
    a.auditReused = null;
    // The audit may have fetched the commit: the key can be read now when it couldn't before.
    key ??= await this.key(run.projectId, run.headSha, command);
    a.auditKey = key;
    if (!key || !judgedDependencies(result.detail)) return;
    const payload: VerificationAudit = {
      id: randomUUID(),
      projectId: run.projectId,
      runId: run.id,
      prNumber: run.prNumber,
      headSha: run.headSha,
      inputKey: key,
      ok: result.ok,
      detail: result.detail.slice(0, VERIFICATION_AUDIT_DETAIL_MAX),
      at: this.ports.now().toISOString(),
    };
    try {
      this.db.append({ projectId: run.projectId, at: payload.at, kind: "audit.recorded", payload });
    } catch (error) {
      // Not stored: a later run audits without reuse, as before.
      this.ports.log(`verification: #${run.prNumber}: store the audit: ${errorMessage(error)}`);
    }
  }

  /** The head's audit input key; null when its dependency files can't be read. */
  private async key(projectId: string, sha: string, command: string): Promise<string | null> {
    try {
      const blobs = await this.ports.dependencyBlobs(projectId, sha);
      return blobs ? auditInputKey(command, blobs) : null;
    } catch {
      // Unknown (the project is gone, git couldn't run): nothing is reused, the audit still runs.
      return null;
    }
  }

  /** The project's stored audits; none when the record can't be read (nothing is reused). */
  private stored(projectId: string): VerificationAudit[] {
    try {
      return this.db
        .records({ projectId, kinds: ["audit.recorded"] })
        .flatMap((r) => (r.kind === "audit.recorded" ? [r.payload] : []));
    } catch {
      return [];
    }
  }
}
