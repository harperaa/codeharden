import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isTestConfigPath,
  planLocalTests,
  retryOf,
} from "../src/harden/verification/local-tests-plan";
import { runInSandbox } from "../src/harden/verification/local-tests-sandbox";
import type { LocalJobSpec } from "../src/harden/verification/ports";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Verification's local tests (phase 4b, `docs/codeharden-verification-mode.md`, "Local tests"):
 * which command runs, the flaky retry, reuse never making a run green, and the sandbox's runner
 * believed only about its own job.
 */

const TESTS = {
  test: "pnpm exec vitest run",
  testRelated: "pnpm exec vitest related --run {files}",
};
const CONFIRMED = { ...TESTS, confirmedAt: "2026-12-01T10:00:00.000Z" };

describe("which local test command a head gets", () => {
  const base = {
    localTests: CONFIRMED,
    outside: false,
    headSha: SHA_B,
    lastPassedHead: SHA_A,
    descends: true,
    changed: ["src/a.ts"],
    failedBefore: ["src/old.test.ts"],
  };

  it("is off without a confirmed test command, and skipped for an outside pull request", () => {
    const off = { test: null, testRelated: null, confirmedAt: null };
    expect(planLocalTests({ ...base, localTests: off })).toEqual({ kind: "off" });
    expect(planLocalTests({ ...base, outside: true })).toMatchObject({ kind: "skip" });
  });

  it("runs the related tests first for the changed and the earlier failing files", () => {
    expect(planLocalTests(base)).toMatchObject({
      kind: "run",
      fast: ["src/a.ts", "src/old.test.ts"],
    });
  });

  it("runs the whole suite alone when a test or build configuration file changed", () => {
    for (const path of [
      "vitest.config.ts",
      "apps/web/vitest.config.mts",
      "tsconfig.base.json",
      "packages/x/package.json",
      "pnpm-lock.yaml",
      ".github/workflows/ci.yml",
    ]) {
      expect(isTestConfigPath(path)).toBe(true);
      expect(planLocalTests({ ...base, changed: ["src/a.ts", path] })).toMatchObject({
        kind: "run",
        fast: null,
      });
    }
    expect(isTestConfigPath("src/package-name.ts")).toBe(false);
  });

  it("runs the whole suite alone without an earlier pass it descends from", () => {
    const full = { kind: "run", fast: null };
    expect(planLocalTests({ ...base, lastPassedHead: null })).toMatchObject(full);
    expect(planLocalTests({ ...base, lastPassedHead: SHA_B })).toMatchObject(full);
    expect(planLocalTests({ ...base, descends: false })).toMatchObject(full);
    expect(planLocalTests({ ...base, descends: null })).toMatchObject(full);
    expect(planLocalTests({ ...base, changed: null })).toMatchObject(full);
    // A changed file's name that isn't a plain relative path never becomes an argument.
    expect(planLocalTests({ ...base, changed: ["src/a.ts", "-x.test.ts"] })).toMatchObject(full);
    expect(planLocalTests({ ...base, changed: ["src/a.ts", "--root=/"] })).toMatchObject(full);
    expect(
      planLocalTests({ ...base, localTests: { ...CONFIRMED, testRelated: null } }),
    ).toMatchObject(full);
  });

  it("retries the failing files alone when the report named them, else the same job", () => {
    const named = { state: "failed" as const, failedFiles: ["src/a.test.ts"], detail: "" };
    expect(retryOf(named, { kind: "testRelated", files: ["src/a.ts"] })).toEqual({
      kind: "test",
      files: ["src/a.test.ts"],
    });
    const unnamed = { state: "failed" as const, failedFiles: null, detail: "" };
    expect(retryOf(unnamed, { kind: "test", files: [] })).toEqual({ kind: "test", files: [] });
  });
});

describe("a test job in the review session's sandbox", () => {
  const spec: LocalJobSpec & { sessionId: string } = {
    projectId: "p1",
    sessionId: "review-1",
    headSha: SHA_A,
    kind: "test",
    command: TESTS.test,
    files: [],
    timeoutMs: 60_000,
  };
  const opts = { cwd: "/ws/r1", pollMs: 1, sleep: async () => undefined, now: () => 0 };

  it("sends only the stored command and believes only answers about its own job", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let jobId = "";
    const answers: unknown[] = [];
    const request = vi.fn(async (command: Record<string, unknown>) => {
      sent.push(command);
      if (command.name === "harden.verify.start") {
        jobId = command.jobId as string;
        answers.push(
          // Another job's answer, and one that doesn't parse: both ignored.
          {
            jobId: "f".repeat(24),
            known: true,
            result: { state: "passed", failedFiles: null, detail: "" },
          },
          { jobId, known: true, result: { state: "passed" } },
          { jobId, known: true, result: null },
          {
            jobId,
            known: true,
            result: { state: "failed", failedFiles: ["a.test.ts"], detail: "x" },
          },
        );
        return { jobId };
      }
      return answers.shift();
    });
    const result = await runInSandbox(request, spec, new AbortController().signal, opts);
    expect(result).toEqual({ state: "failed", failedFiles: ["a.test.ts"], detail: "x" });
    expect(sent[0]).toEqual({
      name: "harden.verify.start",
      sessionId: "review-1",
      jobId,
      cwd: "/ws/r1",
      kind: "test",
      command: TESTS.test,
      files: [],
      headSha: SHA_A,
      timeoutMs: 60_000,
    });
    expect(sent.filter((c) => c.name === "harden.verify.status")).toHaveLength(4);
  });

  it("counts the job gone when the runner forgets it, and refuses a start about another job", async () => {
    let jobId = "";
    const forgets = async (command: Record<string, unknown>) => {
      if (command.name === "harden.verify.start") {
        jobId = command.jobId as string;
        return { jobId };
      }
      return { jobId, known: false, result: null };
    };
    expect(await runInSandbox(forgets, spec, new AbortController().signal, opts)).toMatchObject({
      gone: expect.stringContaining("no longer knows"),
    });
    const other = async (command: Record<string, unknown>) =>
      command.name === "harden.verify.start" ? { jobId: "0".repeat(24) } : { stopped: true };
    await expect(runInSandbox(other, spec, new AbortController().signal, opts)).rejects.toThrow(
      "another test job",
    );
  });
});

describe("a run's local tests", () => {
  let env: VerificationEnv;
  beforeEach(() => {
    env = createVerificationEnv();
    env.service.setMode("p1", true);
  });
  afterEach(() => env.close());

  const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
  const local = (runId: string) =>
    env.service.db.checks({ runId }).filter((c) => c.check === "local_tests");

  async function verify(head: string) {
    env.state.pr = { ...env.state.pr, headSha: head };
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle(3);
  }

  it("has no local_tests check until a person confirmed a command", async () => {
    await verify(SHA_A);
    expect(runs().at(-1)?.state).toBe("passed");
    expect(local(runs().at(-1)?.id as string)).toEqual([]);
    expect(env.state.localJobs).toEqual([]);
  });

  it("runs the confirmed whole suite on this computer, and passes on it", async () => {
    env.service.setLocalTests("p1", TESTS);
    await verify(SHA_A);
    const run = runs().at(-1);
    expect(run?.state).toBe("passed");
    expect(env.state.localJobs).toEqual([
      expect.objectContaining({
        sessionId: null,
        headSha: SHA_A,
        kind: "test",
        command: TESTS.test,
        files: [],
      }),
    ]);
    expect(local(run?.id as string).at(-1)).toMatchObject({ state: "pass", flaky: false });
  });

  it("records a pass on the retry of the failing files as flaky, never a plain pass", async () => {
    env.service.setLocalTests("p1", TESTS);
    env.state.localAnswers.push({
      state: "failed",
      failedFiles: ["src/a.test.ts"],
      detail: "exited 1",
    });
    await verify(SHA_A);
    const run = runs().at(-1);
    expect(run?.state).toBe("passed");
    expect(env.state.localJobs.map((j) => [j.kind, j.files])).toEqual([
      ["test", []],
      ["test", ["src/a.test.ts"]],
    ]);
    expect(local(run?.id as string).at(-1)).toMatchObject({
      state: "pass",
      flaky: true,
      flakyItems: ["src/a.test.ts"],
    });
    expect(env.service.db.records({ kinds: ["flaky.recorded"] }).at(-1)?.payload).toMatchObject({
      check: "local_tests",
      items: ["src/a.test.ts"],
    });
    expect(env.state.posted.at(-1)?.description).toContain("1 flaky test recorded");
  });

  it("fails the run when the retry fails too", async () => {
    env.service.setLocalTests("p1", TESTS);
    const failed = { state: "failed" as const, failedFiles: ["src/a.test.ts"], detail: "exited 1" };
    env.state.localAnswers.push(failed, failed);
    await verify(SHA_A);
    await env.settle(2);
    const checks = local(runs()[0]?.id as string);
    expect(checks.at(-1)).toMatchObject({ state: "fail", cause: "test_failure" });
    expect(runs()[0]?.state).not.toBe("passed");
  });

  it("never turns green on the related tests alone: the whole suite runs after them", async () => {
    env.service.setLocalTests("p1", TESTS);
    await verify(SHA_A);
    env.state.descends.add(`${SHA_A}...${SHA_B}`);
    env.state.pushPaths = ["src/a.ts"];
    env.state.localJobs.length = 0;
    await verify(SHA_B);
    expect(runs().at(-1)?.state).toBe("passed");
    expect(env.state.localJobs.map((j) => [j.kind, j.files])).toEqual([
      ["testRelated", ["src/a.ts"]],
      ["test", []],
    ]);
  });

  it("skips them for an outside pull request, with the reason", async () => {
    env.service.setLocalTests("p1", TESTS);
    env.state.linked = false;
    await env.service.request("p1", 7, null);
    await env.settle(2);
    const run = runs().at(-1);
    if (!run) throw new Error("no run");
    expect(local(run.id).at(-1)).toMatchObject({ state: "skipped" });
    expect(local(run.id).at(-1)?.detail).toContain("outside pull request");
    expect(env.state.localJobs).toEqual([]);
  });

  it("sends a sandboxed project's job to the review session's sandbox, never this computer", async () => {
    env.service.setLocalTests("p1", TESTS);
    env.state.sandbox = "docker";
    env.state.pr = { ...env.state.pr, headSha: SHA_A };
    await env.service.consider("p1", 7);
    await env.settle();
    const reviewer = env.reviewer();
    // Not placed yet: the job waits for the reviewer's sandbox.
    expect(env.state.localJobs).toEqual([]);
    env.state.place.set(reviewer, "sandbox");
    await env.settle();
    await env.service.submitReview(reviewer, APPROVE);
    await env.settle(3);
    expect(env.state.localJobs).toEqual([
      expect.objectContaining({ sessionId: reviewer, command: TESTS.test }),
    ]);
  });
});
