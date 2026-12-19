import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CiResult, HeadChecks } from "../src/harden/verification/ci";
import {
  CI_RERUN_SHOW_MS,
  ciFlakyItems,
  decideCiRerun,
  flakyNote,
  type HeadWorkflowRun,
} from "../src/harden/verification/ci-rerun";
import {
  APPROVE,
  createVerificationEnv,
  failing,
  passing,
  SHA_A,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * One automatic re-run of CI's failed jobs per head, and a pass on it recorded as flaky
 * (`docs/codeharden-verification-design.md` §3.2, "CI"; §10 decision 3; phase 4b).
 */

const wf = (over: Partial<HeadWorkflowRun> = {}): HeadWorkflowRun => ({
  id: 11,
  name: "CI",
  attempt: 1,
  status: "completed",
  conclusion: "failure",
  ...over,
});
const failed: CiResult = { state: "failure", failed: ["test"], person: null, pendingWhy: null };
const decide = (over: Partial<Parameters<typeof decideCiRerun>[0]> = {}) =>
  decideCiRerun({
    ci: failed,
    head: failing(),
    workflowRuns: [wf()],
    asked: null,
    nowMs: 1_000_000,
    ...over,
  });

describe("the re-run rule", () => {
  it("re-runs a first failure's failed workflow runs, naming the failed checks", () => {
    expect(decide({ workflowRuns: [wf(), wf({ id: 12, conclusion: "success" })] })).toEqual({
      kind: "rerun",
      runIds: [11],
      names: ["test"],
    });
  });

  it("re-runs a timed-out workflow run too", () => {
    expect(decide({ workflowRuns: [wf({ conclusion: "timed_out" })] })).toMatchObject({
      kind: "rerun",
      runIds: [11],
    });
  });

  it("re-runs only once per head: a run already at attempt 2 leaves the failure standing", () => {
    expect(decide({ workflowRuns: [wf({ attempt: 2 })] })).toEqual({ kind: "none" });
    // Even when another workflow on the head is still at its first attempt.
    expect(decide({ workflowRuns: [wf({ attempt: 2 }), wf({ id: 12, name: "Lint" })] })).toEqual({
      kind: "none",
    });
  });

  it("waits while the re-run is under way", () => {
    expect(decide({ workflowRuns: [wf({ attempt: 2, status: "in_progress" })] })).toEqual({
      kind: "waiting",
    });
  });

  it("waits a while for a re-run it asked for to show, then lets the failure stand", () => {
    const asked = { names: ["test"], atMs: 1_000_000 };
    expect(decide({ asked, nowMs: asked.atMs + 60_000 })).toEqual({ kind: "waiting" });
    expect(decide({ asked, nowMs: asked.atMs + CI_RERUN_SHOW_MS })).toEqual({ kind: "none" });
  });

  it("never asks again after GitHub refused the re-run", () => {
    const asked = { names: ["test"], atMs: 1_000_000, refused: "403" };
    expect(decide({ asked })).toEqual({ kind: "none" });
  });

  it("doesn't re-run when a failing report isn't a GitHub Actions check", () => {
    const status: HeadChecks = {
      runs: failing().runs,
      statuses: [{ context: "ci/circleci", state: "failure" }],
    };
    expect(decide({ head: status })).toEqual({ kind: "none" });
    const otherApp: HeadChecks = {
      runs: [{ name: "build", status: "completed", conclusion: "failure", app: "buildkite" }],
      statuses: [],
    };
    expect(decide({ head: otherApp })).toEqual({ kind: "none" });
  });

  it("doesn't re-run without a failed workflow run, or for anything but a plain failure", () => {
    expect(decide({ workflowRuns: [] })).toEqual({ kind: "none" });
    expect(decide({ ci: { ...failed, state: "pending" } })).toEqual({ kind: "none" });
    expect(
      decide({ ci: { ...failed, person: { cause: "ci_not_started", detail: "missing" } } }),
    ).toEqual({ kind: "none" });
  });
});

describe("the flaky items", () => {
  it("are what this run saw fail, once a re-run passed", () => {
    const runs = [wf({ attempt: 2, conclusion: "success" })];
    expect(ciFlakyItems(runs, { names: ["test", "test"], atMs: 0 })).toEqual(["test"]);
  });

  it("are the re-run workflows' names after a restart (nothing asked in memory)", () => {
    expect(ciFlakyItems([wf({ attempt: 2, conclusion: "success" })], null)).toEqual(["CI"]);
  });

  it("are empty for a plain pass", () => {
    expect(ciFlakyItems([wf({ conclusion: "success" })], null)).toEqual([]);
    expect(flakyNote([])).toBeNull();
    expect(flakyNote(["test"])).toBe("1 flaky CI job recorded");
    expect(flakyNote(["a", "b"])).toBe("2 flaky CI jobs recorded");
  });
});

describe("a run whose CI fails once", () => {
  let env: VerificationEnv;
  beforeEach(() => {
    env = createVerificationEnv();
    env.service.setMode("p1", true);
    env.state.checks.set(SHA_A, failing());
    env.state.workflowRuns.set(SHA_A, [wf()]);
    // A known diff key, so the verdict stored before a restart still stands after it.
    env.state.diffKeys.set(SHA_A, "dk-1");
  });
  afterEach(() => env.close());

  const lastRun = () => env.service.db.runs({ projectId: "p1", prNumber: 7 }).at(-1);
  const ciChecks = () =>
    env.service.db.checks({ runId: lastRun()?.id }).filter((c) => c.check === "ci");
  const flakyRows = () => env.service.db.records({ kinds: ["flaky.recorded"] });
  const start = async () => {
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
  };
  /** GitHub finishes the re-run with this conclusion. */
  const rerunEnds = (conclusion: "success" | "failure") => {
    env.state.workflowRuns.set(SHA_A, [wf({ attempt: 2, conclusion })]);
    env.state.checks.set(SHA_A, conclusion === "success" ? passing() : failing());
  };

  it("re-runs the failed jobs once and stays pending, with no fix round", async () => {
    await start();
    expect(env.state.reruns).toEqual([11]);
    expect(lastRun()?.state).toBe("running");
    expect(ciChecks()).toEqual([]);
    expect(env.service.db.records({ kinds: ["fix.started"] })).toEqual([]);
    expect(env.state.posted.at(-1)).toMatchObject({ state: "pending" });
  });

  it("records a pass on the re-run as flaky, and says so in the status", async () => {
    await start();
    rerunEnds("success");
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
    expect(ciChecks()).toMatchObject([{ state: "pass", flaky: true, flakyItems: ["test"] }]);
    expect(flakyRows()).toMatchObject([
      { kind: "flaky.recorded", payload: { check: "ci", items: ["test"], runId: lastRun()?.id } },
    ]);
    expect(env.state.posted.at(-1)).toMatchObject({
      state: "success",
      description: "Verified; 1 flaky CI job recorded",
    });
  });

  it("takes a second failure as a failure, and never re-runs again", async () => {
    await start();
    rerunEnds("failure");
    await env.settle(3);
    expect(env.state.reruns).toEqual([11]);
    expect(lastRun()?.state).toBe("failed");
    expect(ciChecks()).toMatchObject([{ state: "fail", flaky: false, flakyItems: [] }]);
    expect(flakyRows()).toEqual([]);
  });

  it("doesn't re-run again after a restart: GitHub's attempt says it happened", async () => {
    await start();
    const service = env.restart();
    await service.resume();
    rerunEnds("failure");
    await env.settle(3);
    expect(env.state.reruns).toEqual([11]);
    expect(lastRun()?.state).toBe("failed");
  });

  it("records a pass after a restart as flaky too", async () => {
    await start();
    const service = env.restart();
    await service.resume();
    rerunEnds("success");
    await env.settle(3);
    expect(lastRun()?.state).toBe("passed");
    expect(ciChecks()).toMatchObject([{ state: "pass", flaky: true, flakyItems: ["CI"] }]);
  });

  it("lets the failure stand when GitHub refuses the re-run", async () => {
    env.state.failRerun = true;
    await start();
    expect(env.state.reruns).toEqual([]);
    expect(lastRun()?.state).toBe("failed");
    expect(ciChecks()).toMatchObject([{ state: "fail", flaky: false }]);
  });

  it("records a plain pass as not flaky", async () => {
    env.state.checks.set(SHA_A, passing());
    env.state.workflowRuns.set(SHA_A, [wf({ conclusion: "success" })]);
    await start();
    expect(lastRun()?.state).toBe("passed");
    expect(ciChecks()).toMatchObject([{ state: "pass", flaky: false, flakyItems: [] }]);
    expect(env.state.posted.at(-1)).toMatchObject({ description: "Verified" });
  });
});
