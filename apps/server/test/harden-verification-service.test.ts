import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pmRecipient } from "../src/harden/verification/services-ports";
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
 * Verification phase 2a (`docs/codeharden-verification-design.md` §3.1-§3.3): the mode's run on a
 * head, fix rounds chosen by code, a person when rounds run out, the on-request path, outside
 * pull requests, stalls, closes and merges, and what is recorded. Real SQLite, scripted ports.
 */

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
});
afterEach(() => env.close());

const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
const lastRun = () => runs().at(-1);
const modeOn = () => env.service.setMode("p1", true);

describe("verification mode", () => {
  it("keeps a stored off, is a person's switch, and is blocked outside a factory", () => {
    expect(env.service.modeView("p1")).toMatchObject({ mode: false, active: false, blocked: null });
    expect(modeOn()).toMatchObject({ mode: true, active: true });
    env.state.project = { ...env.state.project, autonomyMode: "assisted" };
    expect(env.service.modeView("p1")).toMatchObject({ mode: true, active: false });
    expect(env.service.modeView("p1").blocked).toMatch(/factory/);
    expect(env.service.db.records({ kinds: ["mode.changed"] })).toHaveLength(1);
  });

  it("refuses turning the mode on outside a factory, and always lets it be turned off", () => {
    modeOn();
    env.state.project = { ...env.state.project, autonomyMode: "assisted" };
    expect(env.service.setMode("p1", false)).toMatchObject({ mode: false, active: false });
    let refused: unknown;
    try {
      env.service.setMode("p1", true);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ status: 409, code: "verification_not_factory" });
    expect((refused as Error).message).toMatch(/software or dark factory/);
    expect(env.service.modeView("p1").mode).toBe(false);
    expect(env.service.db.records({ kinds: ["mode.changed"] })).toHaveLength(2);
  });

  it("verifies a qualifying head once: pending, a reviewer with its brief, then passed", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    expect(runs()).toHaveLength(1);
    expect(lastRun()).toMatchObject({
      trigger: "mode",
      state: "running",
      changeClass: "small",
      full: true,
    });
    expect(lastRun()?.reviewerUsed?.provider).toBe("codex");
    expect(env.state.posted[0]).toMatchObject({ sha: SHA_A, state: "pending" });
    const review = env.state.started[0];
    expect(review).toMatchObject({ kind: "review", sandbox: null, prNumber: 7 });
    expect(review?.brief).toContain("verification_submit_review");

    expect((await env.service.submitReview(env.reviewer(), APPROVE)).recorded).toBe(true);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "success" });
    // The same head is never verified twice by the mode.
    await env.service.consider("p1", 7);
    await env.settle();
    expect(runs()).toHaveLength(1);
    expect(env.state.pm).toEqual([]);
  });

  it("leaves a pull request alone when it doesn't qualify", async () => {
    modeOn();
    env.state.pr.draft = true;
    await env.service.consider("p1", 7);
    expect(runs()).toEqual([]);
    // A new, ready head that no session owns: past the draft's cached answer, ownership refuses.
    env.state.pr = { ...env.state.pr, draft: false, headSha: SHA_B };
    env.state.linked = false;
    await env.service.consider("p1", 7);
    await env.settle();
    expect(runs()).toEqual([]);
    // The same head once owned qualifies (after the cached answer's lifetime).
    env.state.linked = true;
    env.minutes(11);
    await env.settle();
    expect(runs().map((r) => r.headSha)).toEqual([SHA_B]);
  });

  it("sends one fix round to the owning session with CI's failures and the findings, then records what turned green", async () => {
    modeOn();
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), CHANGES);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "failure" });
    const fix = env.state.messages.find((m) => m.sessionId === "owner");
    expect(fix?.text).toContain("The loop stops one short");
    expect(fix?.text).toMatch(/ci/i);
    const started = env.service.db.records({ kinds: ["fix.started"] });
    expect(started).toHaveLength(1);
    expect(started[0]?.payload).toMatchObject({
      round: 1,
      fixer: { kind: "owning_session", sessionId: "owner" },
    });
    const findings = env.service.db.findings({ projectId: "p1" });
    expect(findings).toMatchObject([{ cause: "defect", path: "src/a.ts", state: "open" }]);
    const checks = env.service.db.checks({ runId: lastRun()?.id });
    expect(checks.find((c) => c.check === "ci")).toMatchObject({
      state: "fail",
      cause: "test_failure",
    });

    // The fixer pushes; the new head passes.
    env.state.pr.headSha = SHA_B;
    await env.service.consider("p1", 7);
    await env.settle();
    expect(lastRun()).toMatchObject({
      headSha: SHA_B,
      trigger: "push",
      previousRunId: runs()[0]?.id,
    });
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
    const finished = env.service.db.records({ kinds: ["fix.finished"] });
    expect(finished[0]?.payload).toMatchObject({ outcome: "pushed", newHead: SHA_B });
    expect((finished[0]?.payload as { turnedGreen?: string[] } | undefined)?.turnedGreen).toEqual(
      expect.arrayContaining(["ci", "review"]),
    );
  });

  it("goes to a person once the rounds are used: an inbox item and one message to the PM", async () => {
    env.state.tuning = { ...env.state.tuning, maxFixAttempts: 1 };
    modeOn();
    env.state.checks.set(SHA_A, failing());
    env.state.checks.set(SHA_B, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    env.state.pr.headSha = SHA_B;
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("needs_person");
    expect(env.service.db.records({ kinds: ["fix.started"] })).toHaveLength(1);
    expect(env.state.inbox).toHaveLength(1);
    expect(env.state.inbox[0]?.body).toMatch(/1 of 1 fix rounds/);
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_B, state: "pending" });
  });

  it("supersedes a run when a new head is pushed during the review", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    env.state.pr.headSha = SHA_B;
    await env.settle(2);
    expect(runs().map((r) => r.state)).toEqual(["superseded", "running"]);
    expect(lastRun()?.headSha).toBe(SHA_B);
  });

  it("ends a run closed mid-way as abandoned, and a merge before it passed as merged_unverified", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    env.state.pr.state = "merged";
    const merge = {
      title: "Add a feature",
      body: "",
      mergeSha: "c".repeat(40),
      baseBranch: "main",
    };
    env.state.merged.set(7, { ...merge, headSha: SHA_A });
    await env.settle();
    expect(lastRun()?.state).toBe("abandoned");
    const overrides = env.service.db.records({ kinds: ["override.recorded"] });
    expect(overrides).toHaveLength(1);
    expect(overrides[0]?.payload).toMatchObject({
      kind: "merged_unverified",
      prNumber: 7,
      headSha: SHA_A,
    });
    expect((overrides[0]?.payload as { checks?: string[] } | undefined)?.checks).toContain(
      "review",
    );
  });

  it("records a merge mid-run on the head that merged, not the run's own", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    // Head B was pushed and merged before the run saw the push.
    env.state.pr.state = "merged";
    const merge = {
      title: "Add a feature",
      body: "",
      mergeSha: "c".repeat(40),
      baseBranch: "main",
    };
    env.state.merged.set(7, { ...merge, headSha: SHA_B });
    await env.settle();
    const overrides = env.service.db.records({ kinds: ["override.recorded"] });
    expect(overrides).toHaveLength(1);
    expect(overrides[0]?.payload).toMatchObject({ kind: "merged_unverified", headSha: SHA_B });
  });

  it("nudges a stalled reviewer, starts a fresh one, and asks a person after two", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    // Idle for the stall minutes (30 by default): seen idle, then past the limit.
    const stall = async () => {
      await env.settle();
      env.minutes(31);
      await env.settle();
    };
    const first = env.reviewer();
    env.state.busy.delete(first);
    await stall();
    expect(env.state.messages.filter((m) => m.sessionId === first)).toHaveLength(1);
    expect(env.state.stopped).toEqual([]);
    await stall();
    expect(env.state.stopped).toContain(first);
    await env.settle();
    const second = env.reviewer();
    expect(second).not.toBe(first);
    env.state.busy.delete(second);
    await stall();
    await stall();
    expect(lastRun()?.state).toBe("needs_person");
    const review = env.service.db
      .checks({ runId: lastRun()?.id })
      .find((c) => c.check === "review");
    expect(review).toMatchObject({ state: "fail", cause: "reviewer_stalled", escalate: true });
  });
});

describe("verify_pull_request", () => {
  it("runs once on request and reports to the PM that asked, without fix rounds", async () => {
    const res = await env.service.request("p1", 7, "pm-1");
    expect(res.kind).toBe("started");
    const again = await env.service.request("p1", 7, "pm-1");
    expect(again.kind).toBe("joined");
    env.state.checks.set(SHA_A, failing());
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()).toMatchObject({ trigger: "request", state: "failed" });
    expect(env.service.db.records({ kinds: ["fix.started"] })).toEqual([]);
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.pm[0]?.sessionId).toBe("pm-1");
  });

  it("refuses an upstream sync and answers a factory item with its checks", async () => {
    env.state.pr.headBranch = "sync/upstream-2026-12-01";
    expect(await env.service.request("p1", 7, null)).toMatchObject({ kind: "refused" });
    env.state.pr.headBranch = "codeden/feature";
    env.state.factoryItem = {
      title: "Item",
      stage: "review",
      checks: [{ name: "ci", state: "pass", detail: null, escalate: false, at: "" }],
    };
    const res = await env.service.request("p1", 7, null);
    expect(res).toMatchObject({ kind: "factory" });
    expect(res.text).toContain("ci: pass");
    expect(runs()).toEqual([]);
  });

  it("sends an outside pull request to a person when no sandbox is set up", async () => {
    env.state.linked = false;
    const res = await env.service.request("p1", 7, null);
    expect(res.text).toMatch(/outside/);
    await env.settle();
    expect(env.state.started).toEqual([]);
    expect(lastRun()?.state).toBe("needs_person");
    const review = env.service.db
      .checks({ runId: lastRun()?.id })
      .find((c) => c.check === "review");
    expect(review?.cause).toBe("no_safe_place");
  });

  it("starts an outside reviewer idle and read-only, briefs it only once it is in the sandbox", async () => {
    env.state.linked = false;
    env.state.sandbox = "docker";
    await env.service.request("p1", 7, null);
    await env.settle();
    expect(env.state.started[0]).toMatchObject({ kind: "review", brief: null, sandbox: "docker" });
    const id = env.reviewer();
    expect((await env.service.submitReview(id, APPROVE)).recorded).toBe(false);
    expect(env.state.messages).toEqual([]);
    env.state.place.set(id, "sandbox");
    await env.settle();
    expect(env.state.messages[0]?.sessionId).toBe(id);
    expect(env.state.messages[0]?.text).toMatch(/must not run/);
    expect((await env.service.submitReview(id, APPROVE)).recorded).toBe(true);
  });

  it("stops an outside reviewer that turns out to be on this computer", async () => {
    env.state.linked = false;
    env.state.sandbox = "docker";
    await env.service.request("p1", 7, null);
    await env.settle();
    env.state.place.set(env.reviewer(), "local");
    await env.settle(2);
    expect(env.state.stopped).toContain(env.reviewer());
    expect(lastRun()?.state).toBe("needs_person");
  });
});

describe("what is recorded", () => {
  const withLesson = {
    ...APPROVE,
    lessons: [{ text: "Run the linter before pushing.", cause: "lint" }],
  } as typeof APPROVE;

  it("keeps lessons listed from trusted work, and puts none in a brief", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), withLesson);
    await env.settle();
    const lessons = env.service.db.lessons("p1");
    expect(lessons).toMatchObject([
      { state: "listed", cause: "lint", times: 1, origin: "verification" },
    ]);
    env.state.pr.headSha = SHA_B;
    await env.service.consider("p1", 7);
    await env.settle();
    const briefs = env.state.started.map((s) => s.brief ?? "");
    expect(briefs.every((b) => !b.includes("Run the linter"))).toBe(true);
    await env.service.submitReview(env.reviewer(), withLesson);
    expect(env.service.db.lessons("p1")[0]?.times).toBe(2);
  });

  it("keeps no lesson when someone the project doesn't trust commented", async () => {
    env.state.commenters = [{ login: "stranger", association: "NONE" } as never];
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const res = await env.service.submitReview(env.reviewer(), withLesson);
    expect(res.message).toMatch(/Lessons weren't kept/);
    expect(env.service.db.lessons("p1")).toEqual([]);
  });

  it("records an escape when a merged revert names a pull request verification passed", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    env.state.merged.set(7, {
      title: "Add a feature",
      body: "",
      mergeSha: "c".repeat(40),
      baseBranch: "main",
      headSha: SHA_A,
    });
    // A revert merged into a release branch leaves the default branch as it was: no escape.
    const revert = {
      title: 'Revert "Add a feature"',
      body: "Reverts #7",
      mergeSha: "d".repeat(40),
      baseBranch: "release/1.x",
      headSha: "e".repeat(40),
    };
    env.state.merged.set(9, revert);
    env.service.onEvent("pr.merged", { projectId: "p1", number: 9 });
    await env.settle();
    expect(env.service.db.records({ kinds: ["escape.recorded"] })).toEqual([]);
    env.state.merged.set(9, { ...revert, baseBranch: "main" });
    env.service.onEvent("pr.merged", { projectId: "p1", number: 9 });
    await env.settle();
    const escapes = env.service.db.records({ kinds: ["escape.recorded"] });
    expect(escapes[0]?.payload).toMatchObject({ prNumber: 7, source: "revert", ref: 9 });
  });

  it("starts a new record carrying the lessons over from the set-aside file", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), withLesson);
    await env.settle();
    const result = await env.service.startNew();
    expect(result.movedTo).toMatch(/set-aside/);
    expect(result).toMatchObject({ importedLessons: 1, importProblem: null });
    expect(env.service.db.runs()).toEqual([]);
    expect(env.service.db.lessons("p1")).toMatchObject([
      { text: "Run the linter before pushing.", state: "listed", importedFrom: result.movedTo },
    ]);
  });

  it("picks a running run up again after a restart and nudges its reviewer", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const id = env.reviewer();
    const service = env.restart();
    await service.resume();
    expect(service.isReviewer(id)).toBe(true);
    expect((await service.submitReview(id, APPROVE)).recorded).toBe(true);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
    expect(SHA_A).toBe(lastRun()?.headSha);
  });

  it("records an outside run as outside before any reviewer exists", async () => {
    env.state.linked = false;
    env.state.sandbox = "docker";
    env.state.failStart = true;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    expect(lastRun()).toMatchObject({ state: "running", outside: true });
    expect(env.state.started).toEqual([]);
  });

  it("never resumes an outside run after a restart that came before its reviewer started", async () => {
    env.state.linked = false;
    env.state.sandbox = "docker";
    env.state.failStart = true;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    // The crash window: the run is recorded, no reviewer exists. After the restart, starts work
    // again and the PR's session would even look like an owner.
    env.state.failStart = false;
    env.state.linked = true;
    const service = env.restart();
    await service.resume();
    await env.settle(3);
    expect(lastRun()?.state).toBe("error");
    expect(env.state.started).toEqual([]);
    expect(env.state.messages).toEqual([]);
    expect(env.state.pm.at(-1)?.sessionId).toBe("pm-1");
  });

  it("stops an outside run's reviewer on restart instead of resuming it", async () => {
    env.state.linked = false;
    env.state.sandbox = "docker";
    await env.service.request("p1", 7, null);
    await env.settle();
    const id = env.reviewer();
    const service = env.restart();
    await service.resume();
    await env.settle(2);
    expect(env.state.stopped).toContain(id);
    expect(lastRun()?.state).toBe("error");
    expect(env.state.messages).toEqual([]);
    expect((await service.submitReview(id, APPROVE)).recorded).toBe(false);
  });
});

describe("who a report goes to", () => {
  const pm = (id: string, archivedAt: string | null = null) => ({ id, archivedAt });

  it("is the PM that asked, while it isn't archived", () => {
    expect(pmRecipient(pm("asked"), [pm("current")])?.id).toBe("asked");
  });

  it("is the project's current PM when the one that asked was archived, never an archived one", () => {
    const old = pm("asked", "2026-12-01T00:00:00.000Z");
    expect(pmRecipient(old, [old, pm("current")])?.id).toBe("current");
    expect(pmRecipient(undefined, [pm("gone", "2026-12-01T00:00:00.000Z")])).toBeUndefined();
  });
});
