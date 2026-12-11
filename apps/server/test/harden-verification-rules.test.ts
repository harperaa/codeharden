import {
  DEFAULT_VERIFICATION_CI_CAUSE_NAMES,
  type MergeCheck,
  type ReviewVerdict,
} from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  ciNamesFromMerged,
  computeCi,
  VERIFICATION_STATUS_CONTEXT,
} from "../src/harden/verification/ci";
import {
  causeOf,
  outcomeOf,
  SKIPPED_AUDIT_PASS,
  withSkippedAudit,
} from "../src/harden/verification/outcome";
import { outsideReviewerRefusal } from "../src/harden/verification/outside-gate";
import { changeClass, ownership, type PrFacts, qualifies } from "../src/harden/verification/rules";
import type { FactoryPr } from "../src/services/factory/github-port";

/**
 * Verification phase 2a's pure rules (`docs/codeharden-verification-design.md` §3.1-§3.3): which
 * pull requests the mode takes, the ownership test, the change class, CI as verification counts
 * it, the outcome with a skipped audit, causes, and the outside reviewer's write gate.
 */

const sha = "a".repeat(40);

const pr = (over: Partial<PrFacts> = {}): PrFacts => ({
  number: 7,
  state: "open",
  draft: false,
  baseBranch: "main",
  headBranch: "codeden/feature",
  headSha: sha,
  headRepo: "me/app",
  author: "me",
  title: "Add a feature",
  labels: [],
  ...over,
});

const session = { startedBy: { kind: "user" as const }, workKey: "issue:7", projectId: "p1" };

const q = (over: Partial<Parameters<typeof qualifies>[0]> = {}) =>
  qualifies({
    pr: pr(),
    session,
    projectId: "p1",
    defaultBranch: "main",
    factoryItem: false,
    sync: false,
    owned: true,
    ...over,
  });

describe("qualifies", () => {
  it("takes an open, ready pull request into the default branch from a person's session it owns", () => {
    expect(q()).toEqual({ qualifies: true });
  });

  it("says why not, in its order: sync first, then factory, state, draft, base, session, ownership", () => {
    expect(q({ sync: true, factoryItem: true })).toMatchObject({ kind: "sync" });
    expect(q({ factoryItem: true, pr: pr({ state: "closed" }) })).toMatchObject({
      kind: "factory",
    });
    expect(q({ pr: pr({ state: "merged", draft: true }) })).toMatchObject({ kind: "closed" });
    expect(q({ pr: pr({ draft: true }) })).toMatchObject({ kind: "draft" });
    expect(q({ pr: pr({ baseBranch: "release" }) })).toMatchObject({ kind: "base" });
    expect(q({ session: null })).toMatchObject({ kind: "session" });
    expect(q({ owned: false })).toMatchObject({ kind: "outside" });
  });

  it("skips the factory's sessions, its own sessions, another project's and unknown starters", () => {
    expect(q({ session: { ...session, workKey: "factory:item-1" } })).toMatchObject({
      kind: "session",
    });
    expect(q({ session: { ...session, workKey: "harden:verify:fix:r1" } })).toMatchObject({
      kind: "session",
    });
    expect(q({ session: { ...session, projectId: "p2" } })).toMatchObject({ kind: "session" });
    for (const kind of ["pm", "orchestrator", "automation"] as const) {
      expect(q({ session: { ...session, startedBy: { kind } } })).toEqual({ qualifies: true });
    }
  });
});

describe("ownership", () => {
  const own = (over: Partial<Parameters<typeof ownership>[0]> = {}) =>
    ownership({
      headRepo: "me/app",
      repo: "Me/App",
      author: "me",
      viewer: "me",
      limits: { trustedAuthors: [] },
      headSha: sha,
      tip: sha,
      tipHolds: false,
      ...over,
    });

  it("owns a head in this repository by this account that is the session's tip", () => {
    expect(own()).toEqual({ owned: true });
    expect(own({ tip: "b".repeat(40), tipHolds: true })).toEqual({ owned: true });
  });

  it("refuses a fork, an untrusted author, and a head the session doesn't hold", () => {
    expect(own({ headRepo: "someone/app" })).toMatchObject({ owned: false });
    expect(own({ headRepo: null })).toMatchObject({ owned: false });
    expect(own({ author: "stranger" })).toMatchObject({ owned: false });
    expect(own({ author: "friend", limits: { trustedAuthors: ["friend"] } })).toEqual({
      owned: true,
    });
    expect(own({ tip: null })).toMatchObject({ owned: false });
    expect(own({ tip: "b".repeat(40) })).toMatchObject({ owned: false });
  });
});

const factoryPr = (over: Partial<FactoryPr> = {}): FactoryPr => ({
  ref: { number: 7, url: "https://github.com/acme/p1/pull/7", state: "open" },
  title: "t",
  body: "",
  headSha: sha,
  headBranch: "b",
  checks: "success",
  failedChecks: [],
  mergeable: "mergeable",
  additions: 10,
  deletions: 2,
  files: ["src/a.ts"],
  ...over,
});
const cls = (p: FactoryPr, added: string[] = [], globs: string[] = []) =>
  changeClass(p, added, { protectedGlobs: globs, smallChangeLines: 50 });

describe("changeClass", () => {
  it("is sensitive for a protected path, a workflow or a dependency file", () => {
    expect(cls(factoryPr({ files: ["src/auth/login.ts"] }), [], ["**/auth/**"])).toBe("sensitive");
    expect(cls(factoryPr({ files: [".github/workflows/ci.yml"] }))).toBe("sensitive");
    expect(cls(factoryPr({ files: ["package.json", "pnpm-lock.yaml"] }))).toBe("sensitive");
  });

  it("is docs_only, small or ordinary from the diff", () => {
    expect(cls(factoryPr({ files: ["docs/guide.md"] }))).toBe("docs_only");
    expect(cls(factoryPr())).toBe("small");
    expect(cls(factoryPr(), ["src/new.ts"])).toBe("ordinary");
    expect(cls(factoryPr({ additions: 200 }))).toBe("ordinary");
  });
});

describe("computeCi", () => {
  const base = {
    listed: ["test"],
    firstSeenMs: 0,
    nowMs: 60_000,
    graceMs: 300_000,
    pendingMinutes: 30,
  };
  const run = (name: string, conclusion: string | null, status = "completed") => ({
    name,
    status,
    conclusion,
    app: "github-actions",
  });

  it("fails on any failure but never on its own status", () => {
    const r = computeCi({
      ...base,
      runs: [run("lint", "failure"), run("test", "success")],
      statuses: [],
    });
    expect(r).toMatchObject({ state: "failure", failed: ["lint"] });
    // A listed check that failed itself has reported.
    expect(computeCi({ ...base, runs: [run("test", "failure")], statuses: [] }).state).toBe(
      "failure",
    );
    const own = computeCi({
      ...base,
      runs: [run("test", "success")],
      statuses: [{ context: VERIFICATION_STATUS_CONTEXT, state: "failure" }],
    });
    expect(own.state).toBe("success");
  });

  it("waits for a list, then asks a person once the grace is over", () => {
    const r = computeCi({ ...base, listed: null, runs: [], statuses: [] });
    expect(r).toMatchObject({ state: "pending", person: null });
    expect(
      computeCi({ ...base, listed: [], nowMs: 400_000, runs: [], statuses: [] }).person?.cause,
    ).toBe("ci_unconfirmed");
  });

  it("is stuck when CI runs past the pending minutes", () => {
    const pending = { ...base, runs: [run("test", null, "in_progress")], statuses: [] };
    expect(computeCi(pending).person).toBeNull();
    expect(computeCi({ ...pending, nowMs: 31 * 60_000 }).person?.cause).toBe("ci_stuck");
  });

  it("is none only when every listed check reported and was skipped", () => {
    expect(computeCi({ ...base, runs: [run("test", "skipped")], statuses: [] }).state).toBe("none");
    const both = { ...base, listed: ["test", "build"], statuses: [] };
    const skipped = [run("test", "skipped"), run("build", "skipped")];
    expect(computeCi({ ...both, runs: skipped }).state).toBe("none");
  });

  it("stays pending while a listed check hasn't reported, then asks a person after the grace", () => {
    const two = { ...base, listed: ["test", "build"], statuses: [] };
    // Missing beside a passed one, beside a skipped one, and every listed check missing.
    for (const runs of [[run("test", "success")], [run("test", "skipped")], []]) {
      expect(computeCi({ ...two, runs })).toMatchObject({ state: "pending", person: null });
      expect(computeCi({ ...two, runs, nowMs: 400_000 })).toMatchObject({
        state: "pending",
        person: { cause: "ci_not_started" },
      });
    }
    // A check from another app that isn't listed doesn't count as reporting.
    const other = [{ ...run("test", "success"), name: "deploy" }];
    expect(computeCi({ ...base, runs: other, statuses: [] }).state).toBe("pending");
  });

  it("waits for a listed check that never reported even beside a failure, then asks a person", () => {
    const failing = { ...base, runs: [run("lint", "failure")], statuses: [] };
    expect(computeCi(failing)).toMatchObject({ state: "pending", failed: ["lint"], person: null });
    expect(computeCi({ ...failing, nowMs: 400_000 })).toMatchObject({
      state: "pending",
      failed: ["lint"],
      person: { cause: "ci_not_started" },
    });
    // An unrelated check still running doesn't hide the missing listed one.
    const unrelated = { ...failing, runs: [run("lint", "failure"), run("x", null, "in_progress")] };
    expect(computeCi({ ...unrelated, nowMs: 400_000 })).toMatchObject({
      state: "pending",
      person: { cause: "ci_not_started" },
    });
    // The listed check itself under way has started: a failure is a failure now.
    const started = { ...failing, runs: [run("lint", "failure"), run("test", null, "queued")] };
    expect(computeCi(started).state).toBe("failure");
  });

  it("lets a missing listed check decide the pending reason over an unrelated running one", () => {
    const input = {
      ...base,
      listed: ["test", "build"],
      runs: [run("test", "success"), run("deploy-preview", null, "in_progress")],
      statuses: [{ context: "external", state: "pending" }],
    };
    const now = computeCi(input);
    expect(now).toMatchObject({ state: "pending", person: null });
    expect(now.pendingWhy).toMatch(/^Listed CI checks didn't report on this head: build/);
    expect(now.pendingWhy).toContain("other checks still running");
    // After the grace it goes to a person as not started, never as CI still running.
    const later = computeCi({ ...input, nowMs: 400_000 });
    expect(later.person).toMatchObject({ cause: "ci_not_started" });
    expect(later.person?.detail).toContain("build");
    // Long past the pending minutes too: the missing check still decides.
    expect(computeCi({ ...input, nowMs: 31 * 60_000 }).person?.cause).toBe("ci_not_started");
    // Once the listed check runs, the running state is CI running again.
    const running = { ...input, runs: [...input.runs, run("build", null, "in_progress")] };
    expect(computeCi(running).pendingWhy).toBe("CI is running");
  });

  it("counts only GitHub Actions runs for names filled from merged pull requests", () => {
    const fromActions = { ...base, listedSource: "merged_prs" as const };
    const otherApp = [{ ...run("test", "success"), app: "someone-else" }];
    const status = [{ context: "test", state: "success" }];
    expect(computeCi({ ...fromActions, runs: otherApp, statuses: [] }).state).toBe("pending");
    expect(computeCi({ ...fromActions, runs: [], statuses: status }).state).toBe("pending");
    expect(computeCi({ ...fromActions, runs: [run("test", "success")], statuses: [] }).state).toBe(
      "success",
    );
    // Names a person listed count any publisher.
    const byPerson = { ...base, listedSource: "person" as const };
    expect(computeCi({ ...byPerson, runs: [], statuses: status }).state).toBe("success");
  });

  it("succeeds when every listed check passed", () => {
    expect(computeCi({ ...base, runs: [run("test", "success")], statuses: [] }).state).toBe(
      "success",
    );
  });

  it("lists only the GitHub Actions checks that reported on every merged head", () => {
    const heads = [
      {
        runs: [
          run("CI result", "success"),
          run("test", "success"),
          { ...run("other", "success"), app: "codecov" },
          run("lint", "success"),
        ],
        statuses: [],
      },
      // A path-filtered workflow ran on the first head only; `lint` was skipped here.
      {
        runs: [
          run("test", "failure"),
          run("CI result", "success"),
          run("No looser classifier verdicts", "success"),
          run("lint", "skipped"),
        ],
        statuses: [],
      },
      { runs: [run("CI result", "success"), run("test", "success")], statuses: [] },
    ];
    expect(ciNamesFromMerged(heads)).toEqual(["CI result", "test"]);
    expect(ciNamesFromMerged([])).toEqual([]);
  });

  it("counts only the named app's runs for a required check that names one", () => {
    const fromProtection = {
      ...base,
      listed: ["CI result", "external"],
      listedSource: "branch_protection" as const,
      listedAppIds: { "CI result": 15368 },
    };
    const ours = { ...run("CI result", "success"), appId: 15368 };
    const external = { context: "external", state: "success" };
    // Another app's run, or a commit status, of the same name doesn't stand in for it.
    const otherApp = { ...run("CI result", "success"), app: "someone-else", appId: 99 };
    expect(computeCi({ ...fromProtection, runs: [otherApp], statuses: [external] }).state).toBe(
      "pending",
    );
    expect(
      computeCi({
        ...fromProtection,
        runs: [],
        statuses: [external, { context: "CI result", state: "success" }],
      }).state,
    ).toBe("pending");
    // A name required from any source counts a commit status.
    expect(computeCi({ ...fromProtection, runs: [ours], statuses: [external] }).state).toBe(
      "success",
    );
    // A listed check that failed still fails; an unlisted one that failed does too.
    const red = { ...ours, conclusion: "failure" };
    expect(computeCi({ ...fromProtection, runs: [red], statuses: [external] }).state).toBe(
      "failure",
    );
    const unlisted = run("No looser classifier verdicts", "failure");
    expect(
      computeCi({ ...fromProtection, runs: [ours, unlisted], statuses: [external] }).state,
    ).toBe("failure");
    // A name that is also an object property is only bound when the list binds it.
    const propertyNames = {
      ...base,
      listed: ["constructor"],
      listedSource: "branch_protection" as const,
      listedAppIds: {},
    };
    expect(
      computeCi({
        ...propertyNames,
        runs: [],
        statuses: [{ context: "constructor", state: "success" }],
      }).state,
    ).toBe("success");
    // Listed and not reported still waits, then goes to a person after the grace.
    expect(
      computeCi({ ...fromProtection, runs: [ours], statuses: [], nowMs: 400_000 }).person,
    ).toMatchObject({ cause: "ci_not_started" });
  });
});

const check = (over: Partial<MergeCheck>): MergeCheck =>
  ({ name: "ci", state: "pass", escalate: false, detail: "", ...over }) as MergeCheck;

const verdict = (over: Partial<ReviewVerdict> = {}): ReviewVerdict =>
  ({
    verdict: "approve",
    summary: "ok",
    criteria: [],
    vision: { aligned: true },
    tests: { adequate: true },
    security: { concerns: [] },
    lessons: [],
    ...over,
  }) as ReviewVerdict;

describe("outcome and causes", () => {
  it("decides a skipped audit from the review alone", () => {
    const checks = [check({ name: "ci" }), check({ name: "security", state: "pending" })];
    expect(withSkippedAudit(checks, null, "outside").outcome).toBe("pending");
    const passed = withSkippedAudit(checks, verdict(), "outside");
    expect(passed.outcome).toBe("pass");
    expect(passed.checks[1]?.detail).toContain(SKIPPED_AUDIT_PASS);
    const concern = withSkippedAudit(
      checks,
      verdict({ security: { concerns: ["eval of input"] } }),
      "x",
    );
    expect(concern.outcome).toBe("fail");
  });

  it("orders escalate before fail before pending", () => {
    expect(outcomeOf([check({ state: "fail" }), check({ escalate: true })])).toBe("escalate");
    expect(outcomeOf([check({ state: "fail" }), check({ state: "pending" })])).toBe("fail");
  });

  it("sets a cause by code for each failed check", () => {
    const ctx = {
      review: null,
      failedCi: ["unit test"],
      ciCauseNames: DEFAULT_VERIFICATION_CI_CAUSE_NAMES,
    };
    expect(causeOf(check({ state: "pass" }), ctx)).toBeNull();
    expect(causeOf(check({ state: "fail" }), ctx)).toBe("test_failure");
    expect(causeOf(check({ state: "fail" }), { ...ctx, failedCi: ["deploy"] })).toBe("ci_other");
    expect(causeOf(check({ name: "size", state: "fail" }), ctx)).toBe("oversize");
    expect(
      causeOf(check({ name: "security", state: "fail", detail: "Audit failed: 2" }), ctx),
    ).toBe("vulnerable_dependency");
    const unmet = verdict({ criteria: [{ criterion: "x", met: false }] } as Partial<ReviewVerdict>);
    expect(causeOf(check({ name: "review", state: "fail" }), { ...ctx, review: unmet })).toBe(
      "criterion_unmet",
    );
    expect(
      causeOf(check({ name: "review", state: "fail" }), {
        ...ctx,
        review: verdict({ vision: { aligned: false } } as Partial<ReviewVerdict>),
      }),
    ).toBe("vision");
  });
});

describe("the outside reviewer's write gate", () => {
  const reviewer = { workKey: "harden:verify:review:r1", autonomy: "read_only" as const };

  it("refuses a read-only verification reviewer that isn't confirmed in a sandbox", () => {
    expect(outsideReviewerRefusal(reviewer, undefined)).toMatch(/sandbox/);
    expect(outsideReviewerRefusal(reviewer, "local")).toMatch(/sandbox/);
    expect(outsideReviewerRefusal(reviewer, "docker")).toBeNull();
    expect(outsideReviewerRefusal(reviewer, "vercel-sandbox")).toBeNull();
  });

  it("leaves every other session alone", () => {
    expect(
      outsideReviewerRefusal({ ...reviewer, autonomy: "auto" } as never, undefined),
    ).toBeNull();
    expect(
      outsideReviewerRefusal({ workKey: "issue:7", autonomy: "read_only" } as never, undefined),
    ).toBeNull();
    expect(outsideReviewerRefusal(undefined, undefined)).toBeNull();
  });
});
