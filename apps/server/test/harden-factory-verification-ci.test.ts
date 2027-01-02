import type {
  FactoryItem,
  FactoryLoop,
  GithubCheck,
  GithubChecksSummary,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenFactoryCommitChecks, hardenFactoryPrChecks } from "../src/harden/factory-ci-checks";
import { inspectCi } from "../src/services/factory/ci-watch";
import type { FactoryContext } from "../src/services/factory/context";
import { GithubFactoryPort } from "../src/services/factory/github-port";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/**
 * A pending `CodeHarden verification` status is never running CI for the factory
 * (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 */

const P = "p-gh";
const VERIFICATION = "CodeHarden verification";

const ctx = {
  ciGraceMs: 60_000,
  projects: { get: () => ({ kind: "github" as const }) },
} as unknown as FactoryContext;
const loop = { tuning: { requireCi: true, watchTimeoutMin: 60 } } as FactoryLoop;
const item = { projectId: P, source: "issue", nudges: {} } as FactoryItem;
const pastLimit = { age: 61 * 60_000, headAge: 61 * 60_000 };
const early = { age: 1_000, headAge: 1_000 };

const check = (
  name: string,
  conclusion: GithubCheck["conclusion"] = "success",
  status = conclusion === null ? "in_progress" : "completed",
): GithubCheck => ({ name, status, conclusion, url: null });

function summary(checks: GithubCheck[]): GithubChecksSummary {
  const pending = checks.filter((c) => c.status !== "completed").length;
  const failed = checks.filter(
    (c) => c.conclusion && !["success", "neutral", "skipped"].includes(c.conclusion),
  ).length;
  return {
    state: failed ? "failure" : pending ? "pending" : checks.length ? "success" : "none",
    total: checks.length,
    passed: checks.length - pending - failed,
    failed,
    pending,
    checks,
  };
}

describe("hardenFactoryPrChecks", () => {
  it("leaves a pending verification status out of CI", () => {
    expect(hardenFactoryPrChecks(summary([check("test"), check(VERIFICATION, null)]))).toEqual({
      reportedChecks: 1,
      checks: "success",
      failedChecks: [],
    });
  });

  it("still waits when a real check is running", () => {
    expect(
      hardenFactoryPrChecks(summary([check("test", null), check(VERIFICATION, null)])),
    ).toMatchObject({ checks: "pending", reportedChecks: 1 });
  });

  it("treats a head with only pending verification as no CI reported", () => {
    expect(hardenFactoryPrChecks(summary([check(VERIFICATION, null, "pending")]))).toEqual({
      reportedChecks: 0,
      checks: "none",
      failedChecks: [],
    });
  });

  it("keeps a failed verification status as a CI failure", () => {
    expect(hardenFactoryPrChecks(summary([check("test"), check(VERIFICATION, "failure")]))).toEqual(
      {
        reportedChecks: 2,
        checks: "failure",
        failedChecks: [VERIFICATION],
      },
    );
  });

  it("still fails when a real check failed", () => {
    expect(
      hardenFactoryPrChecks(summary([check("test", "failure"), check(VERIFICATION, null)])),
    ).toMatchObject({ checks: "failure", failedChecks: ["test"] });
  });
});

describe("hardenFactoryCommitChecks", () => {
  it("leaves a pending verification status out of a commit's CI", () => {
    expect(
      hardenFactoryCommitChecks([
        { name: "test", state: "success" },
        { name: VERIFICATION, state: "pending" },
      ]),
    ).toEqual({ state: "success", failed: [] });
    expect(hardenFactoryCommitChecks([{ name: VERIFICATION, state: "pending" }])).toEqual({
      state: "none",
      failed: [],
    });
    expect(
      hardenFactoryCommitChecks([
        { name: "test", state: "success" },
        { name: VERIFICATION, state: "failure" },
      ]),
    ).toEqual({ state: "failure", failed: [VERIFICATION] });
  });
});

let env: GithubEnv;
let port: GithubFactoryPort;

beforeEach(() => {
  env = createGithubEnv();
  port = new GithubFactoryPort(env.service);
});
afterEach(() => env.close());

function prWith(
  checks: Array<{
    name: string;
    status: "QUEUED" | "IN_PROGRESS" | "COMPLETED";
    conclusion: "SUCCESS" | "FAILURE" | null;
  }>,
) {
  return env.gh.addPr("feature", {}, { checks });
}

describe("factory CI and CodeHarden verification", () => {
  it("does not wait for a pending verification status once CI has passed", async () => {
    const issue = prWith([
      { name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: VERIFICATION, status: "IN_PROGRESS", conclusion: null },
    ]);
    const pr = await port.prDetails(P, issue.number);
    expect(pr.checks).toBe("success");
    expect(pr.reportedChecks).toBe(1);
    expect(inspectCi(ctx, loop, item, { pr }, pastLimit, false).stuck).toBeUndefined();

    const batch = await port.verificationReads(P, [issue.number]);
    const batched = await batch.get(issue.number)?.();
    expect(batched?.checks).toBe("success");
  });

  it("waits while a real check is still running", async () => {
    const issue = prWith([
      { name: "test", status: "IN_PROGRESS", conclusion: null },
      { name: VERIFICATION, status: "IN_PROGRESS", conclusion: null },
    ]);
    const pr = await port.prDetails(P, issue.number);
    expect(pr.checks).toBe("pending");
    expect(inspectCi(ctx, loop, item, { pr }, early, false)).toEqual({});
    expect(inspectCi(ctx, loop, item, { pr }, pastLimit, false).stuck).toBe(
      "CI has not finished within the waiting period.",
    );
  });

  it("counts a head with only pending verification as no CI reported", async () => {
    const issue = prWith([{ name: VERIFICATION, status: "IN_PROGRESS", conclusion: null }]);
    const pr = await port.prDetails(P, issue.number);
    expect(pr.checks).toBe("none");
    expect(pr.reportedChecks).toBe(0);
  });

  it("keeps a failed verification status as a failed CI check", async () => {
    const issue = prWith([
      { name: "test", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: VERIFICATION, status: "COMPLETED", conclusion: "FAILURE" },
    ]);
    const pr = await port.prDetails(P, issue.number);
    expect(pr.checks).toBe("failure");
    expect(pr.failedChecks).toContain(VERIFICATION);
  });
});
