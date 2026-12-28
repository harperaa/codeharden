import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { areaOf } from "../src/harden/verification/recorder";
import {
  APPROVE,
  createVerificationEnv,
  failing,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Verification phase 2a, the review round on admission and a run's end: one run per head under
 * concurrent looks, the mode asked again after every await, reviewers that never outlive their
 * run, check results that change, statuses GitHub refused, retries after `error`, the exact head
 * for reviewer and audit, and what a run records after it ended. Real SQLite, scripted ports.
 */

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
});
afterEach(() => env.close());

const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
const lastRun = () => runs().at(-1);
const modeOn = () => env.service.setMode("p1", true);
const deferred = () => {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
const reviewerOf = (runId: string | undefined) =>
  [...env.state.sessions.values()].find((s) => s.workKey === `harden:verify:review:${runId}`)?.id;

describe("admission", () => {
  it("admits one run when a request and the mode look at the same head at once", async () => {
    modeOn();
    const [res] = await Promise.all([
      env.service.request("p1", 7, "pm-1"),
      env.service.consider("p1", 7),
    ]);
    await env.settle();
    expect(runs().map((r) => r.state)).toEqual(["running"]);
    expect(env.state.detailsCalls).toBe(1);
    expect(env.state.started.filter((s) => s.kind === "review")).toHaveLength(1);
    expect(["started", "joined"]).toContain(res.kind);
  });

  it("reports once to a PM that joined a mode run, when it passes", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    expect((await env.service.request("p1", 7, "pm-1")).kind).toBe("joined");
    expect((await env.service.request("p1", 7, "pm-1")).kind).toBe("joined");
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
    expect(env.state.pm).toEqual([expect.objectContaining({ sessionId: "pm-1" })]);
  });

  it("starts no automatic run when the mode goes off during admission; a request still runs", async () => {
    modeOn();
    const details = env.ports.github.details;
    env.ports.github.details = async (projectId, number) => {
      env.service.setMode("p1", false);
      return details(projectId, number);
    };
    await env.service.consider("p1", 7);
    await env.settle();
    expect(runs()).toEqual([]);
    expect(env.state.started).toEqual([]);
    env.ports.github.details = details;
    expect((await env.service.request("p1", 7, "pm-1")).kind).toBe("started");
  });

  it("refuses details of a newer head than the one it read", async () => {
    env.state.detailsHead = SHA_B;
    const res = await env.service.request("p1", 7, "pm-1");
    expect(res).toMatchObject({ kind: "refused" });
    expect(runs()).toEqual([]);
  });

  it("keeps a mode switch made while the CI names are being filled", async () => {
    modeOn();
    const merged = env.ports.github.mergedHeads;
    env.ports.github.mergedHeads = async (projectId, limit) => {
      env.service.setMode("p1", false);
      return merged(projectId, limit);
    };
    await env.service.consider("p1", 7);
    const settings = env.service.settings.project("p1");
    expect(settings.mode).toBe(false);
    expect(settings.ciChecks?.names).toEqual(["test"]);
    expect(runs()).toEqual([]);
  });

  it("fills a list code filled under the old rule again, from branch protection", async () => {
    const settings = () => env.service.settings.project("p1");
    env.service.settings.setProject("p1", {
      ...settings(),
      ciChecks: { names: ["test", "path-filtered"], source: "merged_prs", confirmedAt: null },
    });
    env.ports.github.requiredChecks = async () => [{ context: "test", appId: 15368 }];
    expect((await env.service.request("p1", 7, "pm-1")).kind).toBe("started");
    expect(settings().ciChecks).toEqual({
      names: ["test"],
      source: "branch_protection",
      appIds: { test: 15368 },
      confirmedAt: null,
    });
  });

  it("never changes a CI list a person set", async () => {
    const settings = () => env.service.settings.project("p1");
    const person = { names: ["mine"], source: "person" as const, confirmedAt: null };
    env.service.settings.setProject("p1", { ...settings(), ciChecks: person });
    let asked = 0;
    env.ports.github.requiredChecks = async () => {
      asked += 1;
      return [{ context: "test", appId: 15368 }];
    };
    expect((await env.service.request("p1", 7, "pm-1")).kind).toBe("started");
    expect(settings().ciChecks).toEqual(person);
    expect(asked).toBe(0);
  });

  it("looks again at a pull request retargeted without a push, after the cached answer expires", async () => {
    modeOn();
    env.state.pr.baseBranch = "release/2.x";
    await env.service.consider("p1", 7);
    await env.settle();
    expect(runs()).toEqual([]);
    env.state.pr.baseBranch = "main";
    await env.settle();
    expect(runs()).toEqual([]);
    env.minutes(11);
    await env.settle();
    expect(runs()).toHaveLength(1);
  });

  it("tries a head again after its run ended in error, a bounded number of times", async () => {
    modeOn();
    const failRun = async () => {
      await env.settle();
      env.state.failRead = true;
      await env.settle(3);
      env.state.failRead = false;
    };
    await failRun();
    await failRun();
    await failRun();
    expect(runs().map((r) => [r.state, r.trigger])).toEqual([
      ["error", "mode"],
      ["error", "retry"],
      ["error", "retry"],
    ]);
    await env.settle(2);
    expect(runs()).toHaveLength(3);
  });
});

describe("the reviewer", () => {
  it("starts on the exact head commit and names the pull request's own base branch", async () => {
    env.state.pr.baseBranch = "release/2.x";
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    const review = env.state.started[0];
    expect(review?.baseRef).toBe(SHA_A);
    expect(review?.brief).toContain("origin/release/2.x");
    expect(review?.brief).toContain(SHA_A.slice(0, 12));
  });

  it("is stopped when its run is superseded, and its late verdict is refused", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const first = env.reviewer();
    env.state.pr.headSha = SHA_B;
    await env.settle(2);
    expect(runs().map((r) => r.state)).toEqual(["superseded", "running"]);
    expect(env.state.stopped).toContain(first);
    expect((await env.service.submitReview(first, APPROVE)).recorded).toBe(false);
  });

  it("is stopped when its start returns after its run ended", async () => {
    modeOn();
    const hold = deferred();
    env.state.holdStart = hold.promise;
    await env.service.consider("p1", 7);
    const firstRun = lastRun()?.id;
    env.state.pr.headSha = SHA_B;
    await env.service.consider("p1", 7);
    hold.release();
    await env.settle();
    expect(runs().map((r) => r.state)).toEqual(["superseded", "running"]);
    const late = reviewerOf(firstRun);
    expect(late).toBeDefined();
    expect(env.state.stopped).toContain(late);
  });

  it("is picked again while the review waits for a provider, and the run records the one used", async () => {
    env.state.reviewerProvider = null;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    expect(lastRun()?.reviewerUsed).toBeNull();
    expect(env.state.started).toEqual([]);
    env.state.reviewerProvider = "codex";
    await env.settle();
    expect(env.state.started[0]).toMatchObject({ kind: "review", provider: "codex" });
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()).toMatchObject({ state: "passed", reviewerUsed: { provider: "codex" } });
  });

  it("reviews a fork's head in the sandbox, fetched from the pull request's ref", async () => {
    env.state.sandbox = "docker";
    env.state.linked = false;
    env.state.pr.headRepo = "someone/p1-fork";
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    // Started idle and read-only in the sandbox, on the base branch: the base repository's
    // branches don't hold a fork's commit.
    expect(env.state.started[0]).toMatchObject({
      kind: "review",
      sandbox: "docker",
      brief: null,
      baseRef: "origin/main",
    });
    const id = env.reviewer();
    // Not fetched, not briefed until its place reads as a sandbox.
    await env.settle();
    expect(env.state.fetches).toEqual([]);
    env.state.place.set(id, "sandbox");
    env.state.tips.set(id, "d".repeat(40));
    await env.settle();
    expect(env.state.fetches).toEqual([{ sessionId: id, number: 7, sha: SHA_A }]);
    const briefs = env.state.messages.filter((m) => m.sessionId === id);
    expect(briefs).toHaveLength(1);
    expect(env.state.stopped).not.toContain(id);
    await env.service.submitReview(id, APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
  });

  it("sends a fork's head to a person when the pull request's ref isn't the run's head", async () => {
    env.state.sandbox = "docker";
    env.state.linked = false;
    env.state.pr.headRepo = "someone/p1-fork";
    env.state.prRef = SHA_B;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    const id = env.reviewer();
    env.state.place.set(id, "sandbox");
    await env.settle();
    expect(env.state.fetches).toHaveLength(1);
    expect(env.state.messages.filter((m) => m.sessionId === id)).toEqual([]);
    expect(env.state.stopped).toContain(id);
    expect(lastRun()?.state).toBe("needs_person");
    const review = env.service.db
      .checks({ runId: lastRun()?.id })
      .find((c) => c.check === "review");
    expect(review).toMatchObject({ cause: "no_safe_place" });
  });

  it("briefs an outside reviewer only when its sandbox checkout is the head", async () => {
    env.state.sandbox = "docker";
    env.state.linked = false;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    const id = env.reviewer();
    env.state.place.set(id, "sandbox");
    env.state.tips.set(id, SHA_B);
    await env.settle();
    expect(env.state.messages.filter((m) => m.sessionId === id)).toEqual([]);
    expect(env.state.stopped).toContain(id);
    expect(lastRun()?.state).toBe("needs_person");
  });
});

describe("checks and statuses", () => {
  it("records a check again when its result changes, and reads the latest", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const id = lastRun()?.id;
    const ci = () =>
      env.service.db
        .checks({ runId: id })
        .filter((c) => c.check === "ci")
        .map((c) => c.state);
    expect(ci()).toEqual(["pass"]);
    await env.settle();
    expect(ci()).toEqual(["pass"]);
    env.state.checks.set(SHA_A, failing());
    await env.settle();
    expect(ci()).toEqual(["pass", "fail"]);
    expect(env.service.get("p1", 7).checks.find((c) => c.check === "ci")?.state).toBe("fail");
  });

  it("doesn't record a recovered run's unchanged checks again", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const id = lastRun()?.id;
    await env.restart().resume();
    await env.settle();
    const ci = env.service.db.checks({ runId: id }).filter((c) => c.check === "ci");
    expect(ci).toHaveLength(1);
  });

  it("tries a status GitHub refused again on the next tick", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    env.state.failStatus = true;
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
    expect(env.state.posted.some((p) => p.state === "success")).toBe(false);
    env.state.failStatus = false;
    await env.settle();
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "success" });
    expect(env.service.status.pending()).toBe(0);
  });

  it("drops a refused status once a newer run on the head has its own", async () => {
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    env.state.failStatus = true;
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    env.state.failStatus = false;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    expect(env.state.posted.filter((p) => p.state === "success")).toEqual([]);
    expect(env.state.posted.at(-1)).toMatchObject({ state: "pending" });
    expect(env.service.status.pending()).toBe(0);
  });

  it("audits exactly the run's head", async () => {
    env.state.tuning = { ...env.state.tuning, auditCommand: "pnpm audit" };
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    expect(env.state.audits).toEqual([SHA_A]);
  });
});

describe("fix rounds and what is recorded after a run", () => {
  it("leaves a fix round open when a request runs on its own head, with the check's CI cause", async () => {
    modeOn();
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    const started = env.service.db.records({ kinds: ["fix.started"] });
    expect(started).toHaveLength(1);
    const ci = env.service.db.checks({ runId: runs()[0]?.id }).find((c) => c.check === "ci");
    const round = started[0]?.payload as { failures: Array<{ check: string; cause: string }> };
    expect(round.failures.find((f) => f.check === "ci")?.cause).toBe(ci?.cause);
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()).toMatchObject({ trigger: "request", state: "failed" });
    expect(env.service.db.records({ kinds: ["fix.finished"] })).toEqual([]);
  });

  it("goes to a person when the owning session can't work and still holds the branch's checkout", async () => {
    modeOn();
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    env.state.stopped.push("owner");
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("needs_person");
    expect(env.state.started.filter((s) => s.kind === "fix")).toEqual([]);
    expect(env.service.db.records({ kinds: ["fix.started"] })).toEqual([]);
  });

  it("records a merge that came after the run ended without passing, once", async () => {
    env.state.checks.set(SHA_A, failing());
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    env.state.merged.set(7, {
      title: "Add a feature",
      body: "",
      mergeSha: "c".repeat(40),
      baseBranch: "main",
      headSha: SHA_A,
    });
    env.service.onEvent("pr.merged", { projectId: "p1", number: 7 });
    await env.settle();
    env.service.onEvent("pr.merged", { projectId: "p1", number: 7 });
    await env.settle();
    const overrides = env.service.db.records({ kinds: ["override.recorded"] });
    expect(overrides).toHaveLength(1);
    expect(overrides[0]?.payload).toMatchObject({ kind: "merged_unverified", headSha: SHA_A });
    const payload = overrides[0]?.payload as { checks: string[] } | undefined;
    expect(payload?.checks).toContain("ci");
  });

  it("starts a new record without leaving a pending reviewer, then looks at the head again", async () => {
    modeOn();
    const hold = deferred();
    env.state.holdStart = hold.promise;
    await env.service.consider("p1", 7);
    const oldRun = lastRun()?.id;
    const reset = env.service.startNew();
    hold.release();
    await reset;
    await env.settle();
    expect(env.state.stopped).toContain(reviewerOf(oldRun));
    expect(runs().map((r) => r.state)).toEqual(["running"]);
    expect(lastRun()?.id).not.toBe(oldRun);
  });
});

describe("areaOf", () => {
  it("is null for paths that share only the root", () => {
    expect(areaOf(["/src/a.ts", "/test/a.test.ts"])).toBeNull();
    expect(areaOf(["src/a/b.ts", "src/a/c.ts"])).toBe("src/a");
  });
});
