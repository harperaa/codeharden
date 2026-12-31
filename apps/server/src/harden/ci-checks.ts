import type { GithubPr, VerificationCiChecks } from "@codeden/contracts";
import {
  type CiInput,
  computeCi,
  type HeadChecks,
  VERIFICATION_STATUS_CONTEXT,
} from "./verification/ci";
import { ciNotApplicable } from "./verification/ci-applicable";
import { CI_LIST_REFILL_MS, deriveCiChecks } from "./verification/ci-list";
import type { WorkflowReader } from "./verification/ci-reader";
import type { VerificationGithub } from "./verification/ports";

/**
 * Whether a pull request's CI has passed or failed, for whoever is told about it
 * (`harden/ci-wake.ts`). Verification's own commit status is never CI: it waits for a review and
 * may still be pending, or fail, when every CI check has passed.
 */

const NOT_FAILED: ReadonlySet<string> = new Set(["success", "neutral", "skipped"]);

/** The pull request with verification's own status taken out of its checks and their counts. */
export function hardenWithoutVerification(pr: GithubPr): GithubPr {
  const own = pr.checks.checks.filter((c) => c.name === VERIFICATION_STATUS_CONTEXT);
  if (own.length === 0) return pr;
  const checks = pr.checks.checks.filter((c) => c.name !== VERIFICATION_STATUS_CONTEXT);
  const running = own.filter((c) => c.status !== "completed").length;
  const ownFailed = own.filter((c) => c.conclusion && !NOT_FAILED.has(c.conclusion)).length;
  const failed = pr.checks.failed - ownFailed;
  const pending = pr.checks.pending - running;
  // GitHub's own word for a failure that isn't in the list stands when ours didn't cause it.
  const failure = failed > 0 || (pr.checks.state === "failure" && ownFailed === 0);
  return {
    ...pr,
    checks: {
      state: failure ? "failure" : pending > 0 ? "pending" : checks.length > 0 ? "success" : "none",
      total: pr.checks.total - own.length,
      passed: pr.checks.passed - (own.length - running - ownFailed),
      failed,
      pending,
      checks,
    },
  };
}

/**
 * How the checks that exist on the head stand once none of them runs: `failed`, or `quiet`, which
 * isn't a pass yet, because GitHub creates a job's check only when the jobs it needs have
 * finished. Null while one runs or there are none. Takes `hardenWithoutVerification`'s answer.
 */
export function checksOutcome(ci: GithubPr): "failed" | "quiet" | null {
  if (!ci.headSha || ci.checks.pending > 0) return null;
  if (ci.checks.state === "failure") return "failed";
  return ci.checks.state === "success" ? "quiet" : null;
}

/** How long the same finished result must stand on a head when the project lists no CI checks. */
export const CI_SETTLED_MS = 60_000;

/** What {@link CiPassed} reads: verification's own GitHub reads and stored list. */
export interface CiReads {
  github: Pick<
    VerificationGithub,
    "headChecks" | "details" | "workflowFiles" | "requiredChecks" | "mergedHeads" | "isOwn"
  >;
  workflows: WorkflowReader;
  /** The project's CI check names as verification stored them; null: none yet. */
  stored(projectId: string): VerificationCiChecks | null;
  now(): Date;
  log(message: string): void;
}

/**
 * Whether CI passed on a pull request's head, by verification's rule (`computeCi`): every CI check
 * the project lists or its default branch requires reported there (one that a workflow's filters
 * keep off this pull request isn't waited for), none failed and none runs. Without any such list
 * the same finished result must have been read twice, `CI_SETTLED_MS` apart.
 */
export class CiPassed {
  private readonly lists = new Map<string, { at: number; list: VerificationCiChecks | null }>();
  private readonly quiet = new Map<string, { result: string; since: number }>();

  /** `notCi`: names that never count as CI here, reported or listed. */
  constructor(
    private readonly reads: CiReads,
    private readonly notCi: readonly string[] = [VERIFICATION_STATUS_CONTEXT],
  ) {}

  /** How many checks passed; null when CI hasn't passed (yet). */
  async count(pr: GithubPr): Promise<number | null> {
    if (!pr.headSha) return null;
    const list = await this.listFor(pr.projectId);
    const read = await this.reads.github.headChecks(pr.projectId, pr.headSha);
    const head: HeadChecks = {
      runs: read.runs.filter((r) => !this.notCi.includes(r.name)),
      statuses: read.statuses.filter((s) => !this.notCi.includes(s.context)),
    };
    const total = head.runs.length + head.statuses.length;
    // A person's list may name one of those too; it isn't CI there either.
    const names = (list?.names ?? []).filter((n) => !this.notCi.includes(n));
    if (list && names.length > 0) {
      const notApplicable = await this.notApplicable(pr, pr.headSha, head, { ...list, names });
      const input = {
        listed: names,
        listedSource: list.source,
        listedAppIds: list.appIds ?? null,
        notApplicable,
      };
      return passes(head, input) ? total : null;
    }
    return this.stands(pr, head) ? total : null;
  }

  /** The stored list, or the one verification would fill, read again at most once an hour. */
  private async listFor(projectId: string): Promise<VerificationCiChecks | null> {
    const stored = this.reads.stored(projectId);
    if (stored?.source === "person") return stored;
    const now = this.reads.now().getTime();
    const known = this.lists.get(projectId);
    if (known && now - known.at < CI_LIST_REFILL_MS) return known.list ?? stored;
    const { github } = this.reads;
    let whole = true;
    const noted = (error: unknown): never => {
      whole = false;
      throw error;
    };
    const required = github.requiredChecks?.bind(github);
    const next = await deriveCiChecks(stored, {
      required: required && (() => required(projectId).catch(noted)),
      merged: () => github.mergedHeads(projectId, 5).catch(noted),
    });
    const list = next ?? stored;
    // An answer GitHub didn't give in full isn't kept: it is asked again next time.
    if (whole) this.lists.set(projectId, { at: now, list });
    return list;
  }

  private async notApplicable(
    pr: GithubPr,
    headSha: string,
    head: HeadChecks,
    ciChecks: VerificationCiChecks,
  ): Promise<string[]> {
    const reported = new Set([
      ...head.runs.map((r) => r.name),
      ...head.statuses.map((s) => s.context),
    ]);
    if (ciChecks.names.every((n) => reported.has(n))) return [];
    const details = await this.reads.github.details(pr.projectId, pr.number);
    if (details.headSha !== headSha) return [];
    return ciNotApplicable(
      this.reads,
      {
        run: { projectId: pr.projectId, prNumber: pr.number, headSha },
        settings: { ciChecks },
        baseBranch: pr.baseBranch,
        pr: details,
        ciWorkflows: null,
        outside: !(await this.reads.github.isOwn(pr.projectId, pr.number)),
      },
      head,
    );
  }

  /** No list: everything reported has passed, and read the same `CI_SETTLED_MS` ago. */
  private stands(pr: GithubPr, head: HeadChecks): boolean {
    const key = `${pr.projectId}:${pr.number}`;
    const succeeded = [
      ...head.runs.filter((r) => r.conclusion === "success").map((r) => r.name),
      ...head.statuses.filter((s) => s.state === "success").map((s) => s.context),
    ];
    if (!passes(head, { listed: succeeded })) {
      this.quiet.delete(key);
      return false;
    }
    const result = JSON.stringify([
      pr.headSha,
      ...[
        ...head.runs.map((r) => `${r.name}:${r.conclusion}`),
        ...head.statuses.map((s) => `${s.context}:${s.state}`),
      ].sort(),
    ]);
    const now = this.reads.now().getTime();
    const before = this.quiet.get(key);
    if (before?.result !== result) {
      this.quiet.set(key, { result, since: now });
      return false;
    }
    return now - before.since >= CI_SETTLED_MS;
  }
}

/** `computeCi` without its deadlines: nobody is asked here when a check never comes. */
function passes(
  head: HeadChecks,
  list: Pick<CiInput, "listed" | "listedSource" | "listedAppIds" | "notApplicable">,
): boolean {
  const never = Number.POSITIVE_INFINITY;
  const clock = { firstSeenMs: 0, nowMs: 0, graceMs: never, pendingMinutes: never };
  return computeCi({ ...head, ...list, ...clock }).state === "success";
}
