import type { GithubPr, VerificationTrackedCheck } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activeCountOf } from "../src/harden/verification/active-count";
import { expectedJobs } from "../src/harden/verification/ci-filters";
import { TOO_LONG } from "../src/harden/verification/ci-reader";
import { KeptFiles } from "../src/harden/verification/track/kept-files";
import { ASKS_PER_MINUTE } from "../src/harden/verification/track/tracker";
import { GithubRateLimitError } from "../src/services/github/client";
import { pr } from "./support/dashboard-env";
import {
  AFTER_MS,
  checkRun,
  prHead,
  recordedWorld,
  SKIPPED_SHARDS,
  scriptedTrack,
  type TrackWorld,
  WORKFLOWS,
  workflowRun,
} from "./support/track-env";
import { createVerificationEnv, type VerificationEnv } from "./support/verification-env";

/**
 * Every check on a pull request's head, and the upstream syncs
 * (`docs/codeharden-verification-page.md`, "Every check on a head" and "Upstream syncs"), against
 * recorded answers: real SQLite, no network.
 */

const SHA = "7".padEnd(40, "a");
const NEXT = "8".padEnd(40, "b");
const QUARANTINE = "Sync quarantine";

let env: VerificationEnv;
let world: TrackWorld;
let calls: Record<string, number>;

const change = (patch: Partial<GithubPr> = {}) => pr("p1", 7, { headSha: SHA, ...patch });

beforeEach(() => {
  world = recordedWorld();
  world.own = false;
  world.open = [change()];
  world.heads.set(SHA, prHead(SHA));
  const track = scriptedTrack(world);
  calls = track.calls;
  env = createVerificationEnv({ untouched: true, track: track.port });
  env.state.nowMs = AFTER_MS;
});
afterEach(() => env.close());

const tick = async (minutes = 0) => {
  env.minutes(minutes);
  await env.service.tracker?.tick();
};
const answer = async () => {
  const a = await env.service.tracker?.prChecks("p1", 7);
  if (!a) throw new Error("no tracker");
  return a;
};
/** A head seen long enough ago that what hasn't reported isn't coming. */
const settled = async () => {
  await tick();
  await tick(6);
  return (await answer()).checks?.checks ?? [];
};
const named = (checks: readonly VerificationTrackedCheck[], name: string) =>
  checks.find((c) => c.name === name);
const recorded = () => env.service.db.records({ kinds: ["head_checks.recorded"] });

describe("every check on a pull request's head", () => {
  it("lists what GitHub reports, whatever it is called", async () => {
    const head = prHead(SHA);
    world.heads.set(SHA, {
      ...head,
      runs: [...head.runs, checkRun("A check added later", "success", { app: "new-app" })],
      statuses: [
        {
          context: "deploy/preview",
          state: "success",
          description: "Ready",
          creator: "bot",
          url: null,
          at: "2026-12-30T16:58:00.000Z",
        },
      ],
    });
    const checks = await settled();
    for (const name of [
      "Test (1/3)",
      "Test (2/3)",
      "Test (3/3)",
      "Typecheck and lint",
      "Build and install",
      "CI result",
      "CodeQL",
      "A check added later",
      "deploy/preview",
    ]) {
      expect(named(checks, name)?.state, name).toBe("passed");
    }
    expect(named(checks, "No looser classifier verdicts")).toMatchObject({
      state: "skipped",
      group: "Classifier comparison",
      why: "Its workflow's path or branch filter leaves this change out.",
    });
  });

  it("calls a check that never reported missing, after giving it time", async () => {
    const head = prHead(SHA);
    world.heads.set(SHA, { ...head, runs: head.runs.filter((r) => r.name !== "CI result") });
    await tick();
    expect(named((await answer()).checks?.checks ?? [], "CI result")?.state).toBe("queued");
    expect(recorded()).toEqual([]);
    const checks = await settled();
    expect(named(checks, "CI result")).toMatchObject({ state: "missing", group: "CI" });
    expect(recorded()).toHaveLength(1);
  });

  it.each([
    ["a draft", { state: "draft" as const }, undefined, /draft/],
    ["docs only", {}, ["docs/a.md"], /Only documentation changed/],
    ["another base", { baseBranch: "next" }, undefined, /pull requests into main/],
  ])("says why the tests were skipped: %s", async (_name, patch, paths, why) => {
    world.open = [change(patch)];
    if (paths) world.paths.set(7, paths);
    const head = prHead(SHA);
    world.heads.set(SHA, {
      ...head,
      runs: [
        ...head.runs.filter((r) => !r.name.startsWith("Test (")),
        checkRun(SKIPPED_SHARDS, "skipped"),
      ],
    });
    const test = (await settled()).find((c) => c.name.startsWith("Test ("));
    expect(test).toMatchObject({ state: "skipped", why: expect.stringMatching(why) });
  });

  it("follows a re-run on the same head: the newest report of a check stands", async () => {
    const head = prHead(SHA);
    const failed = checkRun("Test (2/3)", "failure");
    world.heads.set(SHA, {
      ...head,
      runs: [...head.runs.filter((r) => r.name !== "Test (2/3)"), failed],
    });
    expect(named(await settled(), "Test (2/3)")?.state).toBe("failed");
    const again = checkRun("Test (2/3)", null);
    const at = world.heads.get(SHA);
    if (!at) throw new Error("no head");
    world.heads.set(SHA, {
      ...at,
      runs: [...at.runs, again],
      workflows: at.workflows.map((w) => ({ ...w, attempt: 2 })),
    });
    // The app's own sync saw the pull request's checks change.
    world.open = [change({ updatedAt: "2026-12-30T21:30:00.000Z" })];
    await tick(1);
    expect(named((await answer()).checks?.checks ?? [], "Test (2/3)")).toMatchObject({
      state: "running",
      attempt: 2,
    });
    world.heads.set(SHA, {
      ...at,
      runs: [...at.runs, { ...again, status: "completed", conclusion: "success" }],
    });
    await tick(6);
    const checks = (await answer()).checks?.checks ?? [];
    expect(checks.filter((c) => c.name === "Test (2/3)")).toMatchObject([{ state: "passed" }]);
  });

  it("follows a new head and keeps the old one's record", async () => {
    await settled();
    world.heads.set(NEXT, prHead(NEXT));
    world.open = [change({ headSha: NEXT })];
    await tick(1);
    expect((await answer()).checks?.headSha).toBe(NEXT);
    expect(env.service.db.headChecks("p1", SHA)?.checks.length).toBeGreaterThan(0);
  });

  it("lists each pull request's head with its counts, a merged one too, and no sync", async () => {
    const at = "2026-12-30T20:00:00.000Z";
    const heads = (from: string) => env.service.tracker?.view("p1", from).prs ?? [];
    world.open = [change(), change({ number: 8, headSha: NEXT, headBranch: "sync/x" })];
    expect(heads(at)).toMatchObject([{ prNumber: 7, state: "open", counts: {} }]);
    await settled();
    expect(heads(at)).toMatchObject([
      { prNumber: 7, counts: { passed: 8, skipped: 1 }, ciPassed: null },
    ]);
    world.ciPassed.set(7, true);
    expect(heads(at)).toMatchObject([{ prNumber: 7, ciPassed: true }]);
    // Merged outside the app: it stays, as last read, while the window holds it.
    world.open = [];
    world.closed = [change({ state: "merged", mergedAt: at, closedAt: at })];
    expect(heads(at)).toMatchObject([{ prNumber: 7, state: "merged", counts: { passed: 8 } }]);
    expect(heads("2026-12-30T20:30:00.000Z")).toEqual([]);
  });

  it("reads a settled head once, and never records it twice", async () => {
    await settled();
    const { head } = calls;
    await tick(30);
    expect(calls.head).toBe(head);
    env.restart();
    await tick(1);
    // The record still stands after a restart, until the pull request's checks change.
    expect(calls.head).toBe(head);
    expect(named((await answer()).checks?.checks ?? [], "CI result")?.state).toBe("passed");
    expect(recorded()).toHaveLength(1);
    world.open = [change({ mergeable: "conflicting" })];
    env.restart();
    await tick(1);
    expect(calls.head).toBeGreaterThan(head ?? 0);
  });

  it("doesn't settle while the workflow files can't be read, and asks for them again", async () => {
    const head = prHead(SHA);
    world.heads.set(SHA, { ...head, runs: head.runs.filter((r) => r.name !== "CI result") });
    world.failing.set("workflowFiles", new Error("502"));
    const checks = await settled();
    expect(named(checks, "Workflow files")).toMatchObject({ state: "queued" });
    expect(recorded()).toEqual([]);
    // No files at all, though a workflow ran on this commit, isn't believed either.
    world.failing.clear();
    world.workflows = [];
    await tick(6);
    expect(recorded()).toEqual([]);
    world.workflows = WORKFLOWS;
    await tick(6);
    const again = (await answer()).checks?.checks ?? [];
    expect(named(again, "CI result")?.state).toBe("missing");
    expect(named(again, "Workflow files")).toBeUndefined();
    expect(recorded()).toHaveLength(1);
  });

  it("names a workflow file it couldn't read", async () => {
    const path = ".github/workflows/huge.yml";
    world.workflows = [...WORKFLOWS, { path, text: null }];
    expect(named(await settled(), path)).toMatchObject({
      state: "missing",
      why: "This workflow file couldn't be read, so its checks aren't known.",
    });
  });

  it("never settles on files that take too long, and doesn't keep asking", async () => {
    env.ports.workflows.expected = async () => TOO_LONG;
    const checks = await settled();
    expect(named(checks, "Workflow files")).toMatchObject({
      state: "missing",
      why: expect.stringMatching(/in the time allowed/),
    });
    expect((await answer()).checks?.settled).toBe(false);
    expect(recorded()).toEqual([]);
    const { head } = calls;
    await tick(30);
    expect(calls.head).toBe(head);
    // A push is a new head, with files of its own.
    world.open = [change({ headSha: NEXT })];
    world.heads.set(NEXT, prHead(NEXT));
    await tick(1);
    expect(calls.head).toBe((head ?? 0) + 1);
  });

  it("reads the base branch's files for a pull request from outside, and says so", async () => {
    env.state.own = false;
    expect(named(await settled(), "Workflow files")).toBeUndefined();
    expect(new Set(world.filesOf)).toEqual(new Set([change().baseBranch]));
    world.open = [change({ headSha: NEXT })];
    world.heads.set(NEXT, prHead(NEXT));
    world.paths.set(7, [".github/workflows/ci.yml"]);
    await tick(1);
    expect(named((await answer()).checks?.checks ?? [], "Workflow files")).toMatchObject({
      state: "missing",
      why: expect.stringMatching(/comes from outside and changes workflow files/),
    });
  });

  it("asks again whose pull request it is until it is known to be the project's own", async () => {
    env.state.own = false;
    await tick();
    env.state.own = true;
    world.open = [change({ headSha: NEXT })];
    world.heads.set(NEXT, prHead(NEXT));
    await tick(1);
    expect(world.filesOf).toEqual([change().baseBranch, NEXT]);
  });

  it("keeps what it fetched only for open heads, their bases and releases", async () => {
    await settled();
    expect(world.kept).toEqual(new Set([SHA, change().baseBranch]));
    world.open = [change({ headSha: NEXT })];
    await tick(1);
    expect(world.kept.has(SHA)).toBe(false);
    const files = new KeptFiles();
    const at = { projectId: "p1", ref: SHA };
    const its = { ...at, number: 7, base: "main" };
    files.setTexts(at, new Map([["blob", "text"]]));
    files.setPaths(its, { paths: ["a"], complete: true });
    files.keepOnly("p2", new Set());
    expect([files.text("blob"), files.paths(its)?.paths]).toEqual(["text", ["a"]]);
    expect(files.paths({ ...its, base: "next" })).toBeUndefined();
    files.keepOnly("p1", new Set([NEXT]));
    expect([files.text("blob"), files.paths(its)]).toEqual([undefined, undefined]);
  });

  it("keeps reading the others when one pull request can't be read", async () => {
    world.open = [change(), change({ number: 8, headSha: NEXT, headBranch: "other" })];
    world.heads.set(NEXT, prHead(NEXT));
    world.failing.set(`head:${SHA}`, new Error("404"));
    await tick();
    expect(env.service.db.headChecks("p1", NEXT)?.settled).toBe(true);
    expect(env.service.db.headChecks("p1", SHA)).toBeNull();
    // It waits its turn, then is read.
    const { head } = calls;
    await tick(1);
    expect(calls.head).toBe(head);
    world.failing.clear();
    await tick(5);
    expect(env.service.db.headChecks("p1", SHA)?.settled).toBe(true);
  });

  it("stops everything at a rate limit", async () => {
    world.open = [change(), change({ number: 8, headSha: NEXT, headBranch: "other" })];
    world.failing.set(`head:${SHA}`, new GithubRateLimitError(AFTER_MS + 10 * 60_000));
    await tick();
    expect(calls.head).toBe(1);
    await tick(5);
    expect(calls.head).toBe(1);
  });

  it("shows jobs that wait for others as queued while their workflow runs", async () => {
    const head = prHead(SHA);
    world.heads.set(SHA, {
      ...head,
      runs: head.runs.filter((r) => r.name !== "CI result"),
      workflows: head.workflows.map((w) => ({ ...w, status: "in_progress", conclusion: null })),
    });
    expect(named(await settled(), "CI result")).toMatchObject({
      state: "queued",
      why: "It waits for other jobs of its workflow.",
    });
    expect(recorded()).toEqual([]);
  });

  it("says that CI can't run on a pull request that conflicts", async () => {
    world.open = [change({ mergeable: "conflicting" })];
    world.heads.set(SHA, { runs: [], statuses: [], workflows: [] });
    await tick();
    expect(named((await answer()).checks?.checks ?? [], "CI result")).toMatchObject({
      state: "missing",
      why: "The pull request conflicts with its base branch, so CI can't run.",
    });
  });

  it("asks GitHub at most so often in a minute, and gets to every one in time", async () => {
    const many = Array.from({ length: 40 }, (_, i) => {
      const headSha = `${i + 10}`.padEnd(40, "c");
      world.heads.set(headSha, prHead(headSha));
      return change({ number: 100 + i, headSha, headBranch: `b${i}` });
    });
    world.open = many;
    const asked = () => Object.values(calls).reduce((n, c) => n + c, 0);
    for (let i = 0; i < 6; i += 1) {
      const before = asked();
      await tick(1);
      // The head being read when the minute's share ran out is finished.
      expect(asked() - before).toBeLessThan(ASKS_PER_MINUTE + 10);
    }
    expect(recorded()).toHaveLength(40);
  });

  it("calls a workflow GitHub couldn't start missing", async () => {
    const head = prHead(SHA);
    world.heads.set(SHA, {
      ...head,
      workflows: [
        ...head.workflows,
        workflowRun(77, { name: "Another report", conclusion: "startup_failure" }),
      ],
    });
    expect(named(await settled(), "Another report")).toMatchObject({
      state: "missing",
      why: "GitHub couldn't start this workflow, so it checked nothing.",
    });
  });

  it("answers the last reading, with the problem, while GitHub can't be reached", async () => {
    await settled();
    world.open = [change({ updatedAt: "2026-12-30T22:00:00.000Z" })];
    world.fail = new Error("offline");
    env.minutes(60);
    const a = await answer();
    expect(a.problem).toBe("offline");
    expect(named(a.checks?.checks ?? [], "CI result")?.state).toBe("passed");
  });

  it("shows the nightly suites as not run here, with how the last night went", async () => {
    world.own = true;
    const checks = await settled();
    expect(named(checks, "Playwright end-to-end")).toMatchObject({
      state: "skipped",
      why: "Runs nightly on main, not on pull requests. The last run there: passed.",
    });
  });
});

describe("the jobs a head's workflows define", () => {
  const on = { paths: ["a.ts"], complete: true, baseBranch: "harden", headBranch: "x" };
  const runs = (list: ReturnType<typeof expectedJobs>, name: string) =>
    list.jobs.find((j) => j.name === name)?.runs;

  it("tells filtered out from expected, and never guesses", () => {
    const compare = "No looser classifier verdicts";
    const policy = ["packages/providers/src/policy/a.ts"];
    expect(runs(expectedJobs(WORKFLOWS, "pull_request", on), "CI result")).toBe("yes");
    expect(runs(expectedJobs(WORKFLOWS, "pull_request", on), compare)).toBe("no");
    expect(runs(expectedJobs(WORKFLOWS, "pull_request", { ...on, paths: policy }), compare)).toBe(
      "yes",
    );
    expect(runs(expectedJobs(WORKFLOWS, "pull_request", { ...on, complete: false }), compare)).toBe(
      "unknown",
    );
    const push = { ...on, headBranch: "harden" };
    expect(runs(expectedJobs(WORKFLOWS, "push", push), "CI result")).toBe("yes");
    expect(runs(expectedJobs(WORKFLOWS, "push", push), compare)).toBeUndefined();
    expect(expectedJobs([{ path: "x.yml", text: "on: [" }], "pull_request", on)).toEqual({
      jobs: [],
      unreadable: ["x.yml"],
    });
  });
});

describe("upstream syncs", () => {
  const sync = (patch: Partial<GithubPr> = {}) =>
    change({ headBranch: "sync/2026-12-29", title: "Sync upstream", ...patch });
  const quarantine = (state: string, creator = "github-actions[bot]") => ({
    context: QUARANTINE,
    state,
    description: state === "success" ? "Ready: every commit waited" : "2 commits still wait",
    creator,
    url: null,
    at: "2026-12-30T17:00:00.000Z",
  });
  const syncs = (from = new Date(0).toISOString()) =>
    env.service.tracker?.view("p1", from).syncs ?? [];
  const running = () => activeCountOf(env.service.pageCtx());

  beforeEach(() => {
    world.open = [sync()];
  });

  it("shows its checks and reviews, and counts it while it is under way", async () => {
    await settled();
    expect(syncs()).toMatchObject([
      { prNumber: 7, state: "running", stage: "Waiting for its second review." },
    ]);
    expect(syncs()[0]?.reviews).toMatchObject([
      { name: "Second sync review", verdict: "none yet" },
      { name: "lead", verdict: "approved" },
    ]);
    // Its status comes with the approval: until then that isn't a missing check.
    expect(named(syncs()[0]?.checks?.checks ?? [], QUARANTINE)).toMatchObject({
      state: "skipped",
      why: expect.stringMatching(/second review/),
    });
    expect(running()).toEqual({ active: 1, releases: 0, syncs: 1 });
  });

  it("waits for the owner once approved and out of quarantine, and merges nothing", async () => {
    world.labels.set(7, ["sync-approved"]);
    world.heads.set(SHA, { ...prHead(SHA), statuses: [quarantine("pending")] });
    await settled();
    expect(syncs()[0]).toMatchObject({
      state: "running",
      stage: "Approved; the quarantine isn't over: 2 commits still wait",
    });
    world.heads.set(SHA, { ...prHead(SHA), statuses: [quarantine("success")] });
    await tick(6);
    expect(syncs()[0]).toMatchObject({
      state: "running",
      stage: "Approved; whether its CI passed isn't known yet.",
    });
    world.ciPassed.set(7, false);
    expect(syncs()[0]).toMatchObject({
      state: "running",
      stage: "Approved; a CI check it needs hasn't passed yet.",
    });
    world.ciPassed.set(7, true);
    expect(syncs()[0]).toMatchObject({
      state: "needs_you",
      stage: "Approved by the review: the owner decides the merge.",
    });
    expect(running()).toMatchObject({ syncs: 0 });
  });

  it("names the check an approved sync misses while its CI isn't known to have passed", async () => {
    world.labels.set(7, ["sync-approved"]);
    const head = prHead(SHA);
    const runs = head.runs.filter((r) => r.name !== "CI result");
    world.heads.set(SHA, { ...head, runs, statuses: [quarantine("success")] });
    await settled();
    expect(syncs()[0]).toMatchObject({
      state: "running",
      stage: "Approved; missing on its head: CI result.",
    });
  });

  it("believes the quarantine status only from its own workflow", async () => {
    world.labels.set(7, ["sync-approved"]);
    world.heads.set(SHA, { ...prHead(SHA), statuses: [quarantine("success", "someone")] });
    expect(named(await settled(), QUARANTINE)?.state).toBe("missing");
    expect(syncs()[0]?.state).toBe("running");
  });

  it("is on hold by the owner's label, and failed by its checks", async () => {
    world.labels.set(7, ["sync-hold"]);
    await settled();
    expect(syncs()[0]?.state).toBe("on_hold");
    world.labels.set(7, []);
    const head = prHead(SHA);
    world.heads.set(SHA, { ...head, runs: [...head.runs, checkRun("CI result", "failure")] });
    world.open = [sync({ updatedAt: "2026-12-30T22:00:00.000Z" })];
    await tick(1);
    expect(syncs()[0]).toMatchObject({ state: "failed", stage: "Failed: CI result." });
  });

  it("follows a merge made outside the app, and fills in one that ended before the update", async () => {
    const at = "2026-12-30T20:00:00.000Z";
    world.open = [];
    world.closed = [sync({ state: "merged", mergedAt: at, closedAt: at })];
    await tick();
    expect(syncs()).toMatchObject([{ state: "merged", stage: "Merged." }]);
    expect(named(syncs()[0]?.checks?.checks ?? [], "CI result")?.state).toBe("passed");
    expect(recorded()).toHaveLength(1);
    // It leaves the page with the window it ended in.
    expect(syncs("2026-12-30T20:30:00.000Z")).toEqual([]);
  });
});
