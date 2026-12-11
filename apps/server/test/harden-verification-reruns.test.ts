import { FactoryTuning } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HeadChecks } from "../src/harden/verification/ci";
import type { OutsideAlert } from "../src/harden/verification/ports";
import {
  APPROVE,
  CHANGES,
  createVerificationEnv,
  failing,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Faster reruns (`docs/codeharden-verification-design.md` §3.2, phase 4): a new head reuses the
 * stored review only when what it judged didn't change, a head that descends from the reviewed
 * one gets a delta review, and the final head still gets the full run of every other check
 * before a pass. Real SQLite, scripted ports.
 */

const SHA_C = "c".repeat(40);
const SHA_D = "d".repeat(40);
const SHA_E = "e".repeat(40);

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
  env.service.setMode("p1", true);
  env.state.tuning = FactoryTuning.parse({ auditCommand: "pnpm audit" });
});
afterEach(() => env.close());

const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
const lastRun = () => runs().at(-1);
const reviews = () => env.state.started.filter((s) => s.kind === "review");
const stored = () =>
  env.service.db
    .records({ kinds: ["review.recorded"] })
    .flatMap((r) => (r.kind === "review.recorded" ? [r.payload] : []));
const checkOf = (name: string) =>
  env.service.db
    .checks({ runId: lastRun()?.id })
    .filter((c) => c.check === name)
    .at(-1);
const pending = (): HeadChecks => ({
  runs: [{ name: "test", status: "in_progress", conclusion: null, app: "github-actions" }],
  statuses: [],
});
const success = (): HeadChecks => ({
  runs: [{ name: "test", status: "completed", conclusion: "success", app: "github-actions" }],
  statuses: [],
});
const push = async (sha: string) => {
  env.state.pr = { ...env.state.pr, headSha: sha };
  await env.service.consider("p1", 7);
  await env.settle();
};
/** The first head, reviewed and passed. */
const passFirst = async () => {
  env.state.diffKeys.set(SHA_A, "dk-1");
  await env.service.consider("p1", 7);
  await env.settle();
  await env.service.submitReview(env.reviewer(), APPROVE);
  await env.settle();
  expect(lastRun()?.state).toBe("passed");
};

describe("a push that only brings the default branch in", () => {
  it("costs no review, and turns green only after the full run on the new head", async () => {
    await passFirst();
    const first = runs()[0];
    env.state.diffKeys.set(SHA_B, "dk-1");
    env.state.checks.set(SHA_B, pending());
    await push(SHA_B);
    expect(reviews()).toHaveLength(1);
    // CI is still running on the new head: no pass from the reused review alone.
    expect(lastRun()).toMatchObject({ headSha: SHA_B, state: "running" });
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_B, state: "pending" });
    expect(checkOf("review")).toMatchObject({
      state: "pass",
      reused: { fromRunId: first?.id },
      costUsd: null,
    });
    expect(checkOf("ci")).toBeUndefined();
    // CI's full result on this head, and the audit run on this head, then the pass.
    env.state.checks.set(SHA_B, success());
    await env.settle();
    expect(lastRun()).toMatchObject({ headSha: SHA_B, state: "passed", full: false });
    expect(env.state.audits).toEqual([SHA_A, SHA_B]);
    expect(checkOf("ci")).toMatchObject({ state: "pass", reused: null });
    expect(checkOf("security")).toMatchObject({ state: "pass", reused: null });
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_B, state: "success" });
  });

  it("still fails on the new head's own CI, whatever the review said", async () => {
    await passFirst();
    env.state.diffKeys.set(SHA_B, "dk-1");
    env.state.checks.set(SHA_B, failing());
    await push(SHA_B);
    expect(reviews()).toHaveLength(1);
    expect(lastRun()?.state).toBe("failed");
    expect(checkOf("ci")).toMatchObject({ state: "fail", reused: null });
  });

  it("reviews again when the diff key is unknown", async () => {
    await passFirst();
    await push(SHA_B);
    expect(reviews()).toHaveLength(2);
    expect(reviews()[1]?.brief).not.toContain("git diff");
  });

  it("reviews again after the reviewer settings changed", async () => {
    await passFirst();
    env.state.tuning = { ...env.state.tuning, reviewerModel: "another-model" };
    env.state.diffKeys.set(SHA_B, "dk-1");
    await push(SHA_B);
    expect(reviews()).toHaveLength(2);
  });

  it("reviews again after the description changed (its acceptance criteria)", async () => {
    await passFirst();
    env.state.diffKeys.set(SHA_B, "dk-1");
    env.state.pr = { ...env.state.pr, body: `${env.state.pr.body}\n\nAlso removes the old one.` };
    await push(SHA_B);
    expect(reviews()).toHaveLength(2);
    expect(checkOf("review")?.reused ?? null).toBeNull();
  });
});

describe("a late high alert on a passed head", () => {
  const alert: OutsideAlert = {
    tool: "CodeQL",
    ruleId: "js/sql-injection",
    tags: ["security"],
    severity: "high",
    state: "open",
    dismissedReason: null,
    path: "src/a.ts",
    startLine: 10,
    endLine: 10,
    commit: SHA_A,
    url: "https://github.com/acme/p1/security/code-scanning/1",
    text: "Query built from user input",
  };

  it("reuses the review, runs no reviewer, and still fails security", async () => {
    env.service.setOutsideReviewers("p1", ["CodeQL"]);
    await passFirst();
    env.state.outside.alerts = [alert];
    await env.settle();
    expect(lastRun()).toMatchObject({ trigger: "alert", headSha: SHA_A });
    expect(reviews()).toHaveLength(1);
    // The round waits for the confirmed tools up to `waitForReviewMinutes`.
    env.minutes(11);
    await env.settle();
    expect(lastRun()).toMatchObject({ state: "failed", full: false });
    expect(checkOf("review")).toMatchObject({
      state: "pass",
      reused: { fromRunId: runs()[0]?.id },
    });
    expect(checkOf("security")).toMatchObject({ state: "fail", reused: null });
    expect(checkOf("security")?.detail).toMatch(/Code scanning: CodeQL/);
    // The audit ran again on the head: only the review is reused.
    expect(env.state.audits).toEqual([SHA_A, SHA_A]);
    expect(env.state.posted.map((p) => p.state)).toEqual([
      "pending",
      "success",
      "pending",
      "failure",
    ]);
  });
});

describe("new commits after a review", () => {
  it("get a delta review with the earlier verdict and findings, at most two in a row", async () => {
    env.state.diffKeys.set(SHA_A, "dk-1");
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), {
      ...CHANGES,
      vision: { aligned: false, note: "Adds a second settings store" },
    });
    await env.settle();
    expect(lastRun()?.state).toBe("failed");

    // The fix descends from the reviewed head: only the delta is reviewed.
    env.state.diffKeys.set(SHA_B, "dk-2");
    env.state.descends.add(`${SHA_A}...${SHA_B}`);
    env.state.checks.set(SHA_B, failing());
    await push(SHA_B);
    const delta = reviews()[1];
    expect(delta?.brief).toContain(`git diff ${SHA_A.slice(0, 12)}..${SHA_B.slice(0, 12)}`);
    expect(delta?.brief).toContain("The loop stops one short");
    expect(delta?.brief).toContain("request_changes: Off by one");
    expect(delta?.brief).toContain("not aligned with the vision: Adds a second settings store");
    await env.service.submitReview(env.reviewer(), CHANGES);
    await env.settle();
    expect(stored().at(-1)).toMatchObject({
      headSha: SHA_B,
      scope: "delta",
      deltaFrom: SHA_A,
      chain: 1,
    });
    expect(lastRun()?.full).toBe(false);

    env.state.diffKeys.set(SHA_C, "dk-3");
    env.state.descends.add(`${SHA_B}...${SHA_C}`);
    env.state.tuning = { ...env.state.tuning, maxFixAttempts: 5 };
    await push(SHA_C);
    expect(reviews()[2]?.brief).toContain(`git diff ${SHA_B.slice(0, 12)}..`);
    await env.service.submitReview(env.reviewer(), CHANGES);
    await env.settle();
    expect(stored().at(-1)).toMatchObject({ headSha: SHA_C, chain: 2 });

    // Two deltas came in a row: the next head gets a whole review.
    env.state.diffKeys.set(SHA_D, "dk-4");
    env.state.descends.add(`${SHA_C}...${SHA_D}`);
    await push(SHA_D);
    expect(reviews()[3]?.brief).not.toContain("git diff");
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(stored().at(-1)).toMatchObject({ headSha: SHA_D, scope: "whole", chain: 0 });
  });

  it("get a whole review after a force push, or when GitHub can't say", async () => {
    await passFirst();
    env.state.diffKeys.set(SHA_B, "dk-2");
    await push(SHA_B);
    expect(reviews()[1]?.brief).not.toContain("git diff");
    env.state.diffKeys.set(SHA_E, "dk-5");
    env.state.descends.add(`${SHA_B}...${SHA_E}`);
    env.state.failDescends = true;
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    await push(SHA_E);
    expect(reviews()[2]?.brief).not.toContain("git diff");
  });

  it("get a whole review after the pull request was retargeted to another base", async () => {
    env.state.diffKeys.set(SHA_A, "dk-1");
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), CHANGES);
    await env.settle();
    // A descendant head on a pull request that now targets another branch.
    env.state.pr = { ...env.state.pr, baseBranch: "release" };
    env.state.diffKeys.set(SHA_B, "dk-2");
    env.state.descends.add(`${SHA_A}...${SHA_B}`);
    await push(SHA_B);
    expect(reviews().at(-1)?.brief).not.toContain("git diff");
  });
});

describe("a restart", () => {
  it("uses the verdict stored before it while the diff is the same, and reviews again when it isn't", async () => {
    env.state.diffKeys.set(SHA_A, "dk-1");
    env.state.checks.set(SHA_A, pending());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("running");

    await env.restart().resume();
    env.state.checks.set(SHA_A, success());
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
    expect(reviews()).toHaveLength(1);
    expect(env.state.messages).toEqual([]);
  });

  it("still counts a run with a delta review as not full", async () => {
    env.state.diffKeys.set(SHA_A, "dk-1");
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), CHANGES);
    await env.settle();
    env.state.diffKeys.set(SHA_B, "dk-2");
    env.state.descends.add(`${SHA_A}...${SHA_B}`);
    env.state.checks.set(SHA_B, pending());
    await push(SHA_B);
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(stored().at(-1)).toMatchObject({ headSha: SHA_B, scope: "delta" });
    expect(lastRun()?.state).toBe("running");

    await env.restart().resume();
    env.state.checks.set(SHA_B, success());
    await env.settle();
    expect(lastRun()).toMatchObject({ headSha: SHA_B, state: "passed", full: false });
  });

  it("drops a stored verdict whose diff no longer matches", async () => {
    env.state.diffKeys.set(SHA_A, "dk-1");
    env.state.checks.set(SHA_A, pending());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();

    // Retargeted while the app was down: the diff GitHub gives now is another.
    env.state.diffKeys.set(SHA_A, "dk-other");
    await env.restart().resume();
    env.state.checks.set(SHA_A, success());
    await env.settle();
    expect(lastRun()?.state).toBe("running");
  });
});
