import type { VerificationLocalJobResult, VerificationLocalTestKind } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import {
  flakyItemsOf,
  LOCAL_TESTS_TIMEOUT_MS,
  type LocalPlan,
  planLocalTests,
  retryOf,
} from "./local-tests-plan";
import type { RunCheck } from "./outcome";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";

/**
 * A run's `local_tests` check (phase 4b, `docs/codeharden-verification-mode.md`, "Local tests"):
 * the project's confirmed commands on the run's head, beside CI and the audit. Off (no check at
 * all) until a person confirmed a `test` command; skipped, with the reason, for an outside pull
 * request or when no place to run it exists.
 *
 * Where it runs follows where the project's sessions run: on this computer for a project that
 * isn't sandboxed; in the review session's sandbox, through that session's own runner, for one
 * that is (never here). The command and the files are the server's own: the stored, confirmed
 * command, and file lists from GitHub and the job's own report.
 */

/** What a run's local tests came to; null while they haven't finished. */
export interface LocalTestsResult {
  state: "pass" | "fail" | "skipped";
  detail: string;
  /** What passed only on a retry (files, or the command): recorded flaky. */
  flaky: string[];
}

export interface LocalTestsState {
  running: boolean;
  result: LocalTestsResult | null;
  /** Ends the job when the run ends (superseded, closed) or its record is set aside. */
  abort: AbortController | null;
  /** Times the review session's sandbox went away under a job: two, and it is skipped. */
  restarts: number;
}

export function newLocalTestsState(): LocalTestsState {
  return { running: false, result: null, abort: null, restarts: 0 };
}

/** A job's sandbox (its runner) no longer knows it: the job is run again elsewhere. */
class Gone extends Error {}

const SANDBOX_GONE_LIMIT = 2;

export class LocalTests {
  /** The test files that failed on a pull request's last failed local run, by `project#pr`. */
  private readonly failedBefore = new Map<string, string[]>();

  constructor(
    private readonly ports: VerificationPorts,
    private readonly db: VerificationRecordDb,
  ) {}

  /** Start the run's local tests once a place to run them is known; nothing when off or done. */
  kick(a: ActiveRun): void {
    const local = a.local;
    if (!a.settings.localTests.test || local.running || local.result || a.ended) return;
    if (a.outside) {
      local.result = skip("an outside pull request: its code doesn't run here");
      return;
    }
    const where = this.place(a);
    if (where === "wait") return;
    if (typeof where === "object" && "skip" in where) {
      local.result = skip(where.skip);
      return;
    }
    const sessionId = where === "here" ? null : where.sessionId;
    local.running = true;
    const abort = new AbortController();
    local.abort = abort;
    void this.run(a, sessionId, abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) local.result = result;
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted) return;
        if (error instanceof Gone) {
          local.restarts += 1;
          this.ports.log(`verification: #${a.run.prNumber}: ${error.message}`);
          if (local.restarts >= SANDBOX_GONE_LIMIT) {
            local.result = skip(`the review session's sandbox went away twice (${error.message})`);
          }
          return;
        }
        local.result = { state: "fail", detail: `Local tests: ${errorMessage(error)}`, flaky: [] };
      })
      .finally(() => {
        local.running = false;
        if (local.abort === abort) local.abort = null;
      });
  }

  /**
   * The `local_tests` check as the run's step sees it: null when local tests are off; pending
   * while they run or wait for their place.
   */
  check(a: ActiveRun): RunCheck | null {
    if (!a.settings.localTests.test) return null;
    const r = a.local.result;
    const at = this.ports.now().toISOString();
    if (!r) {
      return {
        name: "local_tests",
        state: "pending",
        detail: a.local.running ? "Local tests running" : "Local tests waiting for their place",
        escalate: false,
        at,
      };
    }
    return { name: "local_tests", state: r.state, detail: r.detail, escalate: false, at };
  }

  /**
   * Here, through the review session's sandbox, or wait. A sandboxed project's tests never run
   * on this computer: without a review session in a sandbox (a reused review starts none) they are
   * skipped, with the reason.
   */
  private place(a: ActiveRun): "here" | "wait" | { sessionId: string } | { skip: string } {
    const sessions = this.ports.sessions;
    if (!sessions.sandboxFor(a.run.projectId)) return "here";
    const reviewer = a.reviewer;
    if (!reviewer) {
      // The review came from an earlier run, or goes to a person: no reviewer will start.
      if (a.verdict || a.reviewPerson || a.review?.plan.kind === "reuse") {
        return { skip: "a sandboxed project, and no review session's sandbox to run them in" };
      }
      return "wait";
    }
    const place = sessions.place(reviewer.sessionId);
    if (place === "unknown") return "wait";
    if (place === "local") {
      return { skip: "a sandboxed project whose review session isn't in a sandbox" };
    }
    return { sessionId: reviewer.sessionId };
  }

  private async plan(a: ActiveRun): Promise<LocalPlan> {
    const { run } = a;
    const passed = this.db
      .checks({ projectId: run.projectId })
      .filter(
        (c) =>
          c.prNumber === run.prNumber &&
          c.check === "local_tests" &&
          c.state === "pass" &&
          c.reused === null &&
          c.headSha !== run.headSha,
      )
      .sort((x, y) => x.finishedAt.localeCompare(y.finishedAt))
      .pop();
    const last = passed?.headSha ?? null;
    let descends: boolean | null = null;
    let changed: string[] | null = null;
    if (last && a.settings.localTests.testRelated) {
      const gh = this.ports.github;
      descends = await gh.descends(run.projectId, last, run.headSha).catch(() => null);
      if (descends) {
        const paths = gh.pushPaths
          ? await gh.pushPaths(run.projectId, last, run.headSha).catch(() => [])
          : [];
        changed = paths.length > 0 ? paths : null;
      }
    }
    return planLocalTests({
      localTests: a.settings.localTests,
      outside: a.outside,
      headSha: run.headSha,
      lastPassedHead: last,
      descends,
      changed,
      failedBefore: this.failedBefore.get(key(a)) ?? [],
    });
  }

  private async run(
    a: ActiveRun,
    sessionId: string | null,
    signal: AbortSignal,
  ): Promise<LocalTestsResult> {
    const plan = await this.plan(a);
    if (plan.kind === "off") return skip("no local test command confirmed");
    if (plan.kind === "skip") return skip(plan.reason);
    const commands = a.settings.localTests;
    const job = async (kind: VerificationLocalTestKind, files: readonly string[]) => {
      const command = kind === "test" ? commands.test : commands.testRelated;
      if (!command) throw new Error(`no ${kind} command confirmed`);
      const result = await this.ports.localTests(
        {
          projectId: a.run.projectId,
          sessionId,
          headSha: a.run.headSha,
          kind,
          command,
          files: [...files],
          timeoutMs: LOCAL_TESTS_TIMEOUT_MS,
        },
        signal,
      );
      if ("gone" in result) throw new Gone(result.gone);
      return result;
    };
    // A job, and once more when it fails: a pass then is a flaky pass.
    const withRetry = async (kind: VerificationLocalTestKind, files: readonly string[]) => {
      const first = await job(kind, files);
      if (first.state !== "failed" || signal.aborted) return { result: first, flaky: [] };
      const again = retryOf(first, { kind, files });
      const second = await job(again.kind, again.files);
      if (second.state === "passed") {
        return { result: second, flaky: flakyItemsOf(first, kind) };
      }
      // The retry's failing files when it named them, else the first run's.
      const failedFiles = second.failedFiles ?? first.failedFiles;
      return { result: { ...second, failedFiles } as VerificationLocalJobResult, flaky: [] };
    };
    const flaky: string[] = [];
    if (plan.fast) {
      const fast = await withRetry("testRelated", plan.fast);
      flaky.push(...fast.flaky);
      if (fast.result.state === "failed") return this.failed(a, fast.result, "Related tests");
      // Skipped (no checkout): the full run below decides alone.
    }
    const full = await withRetry("test", []);
    flaky.push(...full.flaky);
    if (full.result.state === "failed") return this.failed(a, full.result, "Local tests");
    if (full.result.state === "skipped") return skip(full.result.detail);
    this.failedBefore.delete(key(a));
    const items = [...new Set(flaky)];
    return {
      state: "pass",
      detail: items.length
        ? `Local tests passed on a retry; flaky: ${items.join(", ")}`.slice(0, 500)
        : "Local tests passed",
      flaky: items,
    };
  }

  private failed(a: ActiveRun, r: VerificationLocalJobResult, what: string): LocalTestsResult {
    if (r.failedFiles?.length) this.failedBefore.set(key(a), [...r.failedFiles]);
    const files = r.failedFiles?.length ? ` (${r.failedFiles.slice(0, 10).join(", ")})` : "";
    return {
      state: "fail",
      detail: `${what} failed${files}: ${r.detail}`.slice(0, 500),
      flaky: [],
    };
  }
}

const key = (a: ActiveRun) => `${a.run.projectId}#${a.run.prNumber}`;

function skip(reason: string): LocalTestsResult {
  return { state: "skipped", detail: `Local tests skipped: ${reason}`, flaky: [] };
}
