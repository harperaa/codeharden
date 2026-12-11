import type { Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auditHead } from "../src/harden/verification/audit-head";
import type { VerificationPorts } from "../src/harden/verification/ports";
import type { VerificationRecordDb } from "../src/harden/verification/record-db";
import { StatusOutbox } from "../src/harden/verification/status-outbox";
import type { Exec, ExecResult } from "../src/services/exec";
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
 * Verification phase 2a, what a run must not do once the world moved under it: a base branch
 * changed on the same head, a run let go while it dispatched a fix, a refused dispatch, a new
 * record while a verdict waited on GitHub, an outside reviewer that never gets ready, a restart
 * with a stopped reviewer, statuses that arrive out of order, and an audit checkout that fails.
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
const fixRecords = (kind: "fix.started" | "fix.finished") =>
  env.service.db.records({ kinds: [kind] }).map((r) => r.payload as { outcome?: string });

describe("a run whose ground moved", () => {
  it("checks and reviews again when the base branch changes on the same head", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const first = env.reviewer();
    expect(env.state.detailsCalls).toBe(1);
    env.state.pr.baseBranch = "release/2.x";
    await env.settle();
    expect(env.state.stopped).toContain(first);
    expect(env.state.detailsCalls).toBe(2);
    const second = env.reviewer();
    expect(second).not.toBe(first);
    expect(env.state.started.at(-1)?.brief).toContain("origin/release/2.x");
    expect((await env.service.submitReview(first, APPROVE)).recorded).toBe(false);
    expect(runs().map((r) => r.state)).toEqual(["running"]);
    await env.service.submitReview(second, APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
  });

  it("starts no run when the mode goes off while the old head's run is superseded", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const stop = env.ports.sessions.stop;
    env.ports.sessions.stop = async (id) => {
      env.service.setMode("p1", false);
      return stop(id);
    };
    env.state.pr.headSha = SHA_B;
    await env.service.consider("p1", 7);
    expect(runs().map((r) => r.state)).toEqual(["superseded"]);
    expect(env.state.started.filter((s) => s.kind === "review")).toHaveLength(1);
  });
});

describe("fix rounds", () => {
  it("stops a fixer whose run was let go while it started, and records no round", async () => {
    modeOn();
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    // The owner can't take work and its checkout is elsewhere: a fixer session is started.
    env.state.stopped.push("owner");
    (env.owner as { branch: string }).branch = "codeden/elsewhere";
    const hold = deferred();
    env.state.holdStart = hold.promise;
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle(0);
    await env.service.startNew();
    hold.release();
    await env.settle(0);
    const fixer = env.state.started.findIndex((s) => s.kind === "fix");
    expect(fixer).toBeGreaterThan(-1);
    expect(env.state.stopped).toContain(`fix-${fixer + 1}`);
    expect(fixRecords("fix.started")).toEqual([]);
  });

  it("releases a round whose message was refused, and sends it on the next pass", async () => {
    modeOn();
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    env.state.failMessage = true;
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("running");
    // Every refused pass releases its reservation.
    const released = fixRecords("fix.finished");
    expect(released.length).toBeGreaterThan(0);
    expect(released.every((f) => f.outcome === "not_sent")).toBe(true);
    env.state.failMessage = false;
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    const rounds = env.service.db
      .records({ kinds: ["fix.started"] })
      .map((r) => (r.payload as { round: number }).round);
    // None of the refused ones counted: the round that went is still round 1.
    expect(rounds.length).toBe(released.length + 1);
    expect(new Set(rounds)).toEqual(new Set([1]));
    expect(env.state.messages.filter((m) => m.sessionId === "owner")).toHaveLength(1);
  });
});

describe("a new record", () => {
  it("is started once when asked twice at the same moment", async () => {
    const [x, y] = await Promise.all([env.service.startNew(), env.service.startNew()]);
    expect(x).toBe(y);
  });

  it("gets no lesson from a verdict whose run was let go while GitHub answered", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const hold = deferred();
    const commenters = env.ports.github.commenters;
    env.ports.github.commenters = async (projectId, number) => {
      await hold.promise;
      return commenters(projectId, number);
    };
    const withLesson = {
      ...APPROVE,
      lessons: [{ text: "Run the linter before pushing.", cause: "lint" }],
    } as typeof APPROVE;
    const verdict = env.service.submitReview(env.reviewer(), withLesson);
    await env.service.startNew();
    hold.release();
    expect((await verdict).message).toMatch(/new record was started/);
    expect(env.service.db.lessons("p1")).toEqual([]);
  });
});

describe("outside reviewers", () => {
  const outside = async () => {
    env.state.sandbox = "docker";
    env.state.linked = false;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    return env.reviewer();
  };

  it("go to a person when they aren't ready in their sandbox in time", async () => {
    const id = await outside();
    env.minutes(29);
    await env.settle();
    expect(lastRun()?.state).toBe("running");
    env.minutes(2);
    await env.settle();
    expect(env.state.stopped).toContain(id);
    expect(lastRun()?.state).toBe("needs_person");
    expect(env.state.inbox.at(-1)?.body).toMatch(/within 30 minutes/);
  });

  it("go to a person when their session couldn't start", async () => {
    const id = await outside();
    (env.state.sessions.get(id) as { status: Session["status"] }).status = "failed";
    await env.settle();
    expect(lastRun()?.state).toBe("needs_person");
    expect(env.state.inbox.at(-1)?.body).toMatch(/couldn't start/);
  });
});

describe("after a restart", () => {
  it("starts a new reviewer instead of picking up one that had stopped", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    const first = env.reviewer();
    (env.state.sessions.get(first) as { status: Session["status"] }).status = "stopped";
    await env.restart().resume();
    await env.settle();
    expect(env.reviewer()).not.toBe(first);
    expect(env.state.started.filter((s) => s.kind === "review")).toHaveLength(2);
  });

  it("carries the findings recorded before it into the fix round", async () => {
    modeOn();
    env.state.checks.set(SHA_A, failing());
    await env.service.consider("p1", 7);
    await env.settle();
    env.state.failMessage = true;
    await env.service.submitReview(env.reviewer(), CHANGES);
    await env.settle();
    await env.restart().resume();
    env.state.failMessage = false;
    await env.settle();
    // The verdict was in memory: the failure waits for the review, then goes with the findings.
    env.minutes(240);
    await env.settle();
    const fix = env.state.messages.filter((m) => m.sessionId === "owner");
    expect(fix).toHaveLength(1);
    expect(fix[0]?.text).toContain("The loop stops one short");
  });
});

describe("the status outbox", () => {
  const run = (id: string, prNumber: number, sha: string) => ({
    projectId: "p1",
    prNumber,
    id,
    headSha: sha,
  });

  function outbox(opts: { runsFail?: () => boolean } = {}) {
    const posted: Array<{ sha: string; state: string }> = [];
    const gate = { fail: false, hold: null as Promise<void> | null };
    const ports = {
      log: () => undefined,
      github: {
        postStatus: async (_p: string, sha: string, state: string) => {
          const hold = gate.hold;
          gate.hold = null;
          if (hold) await hold;
          if (gate.fail) throw new Error("GitHub is down");
          posted.push({ sha, state });
        },
      },
    } as unknown as VerificationPorts;
    const db = {
      runs: ({ prNumber }: { prNumber: number }) => {
        if (opts.runsFail?.()) throw new Error("the record is busy");
        return [{ id: `r${prNumber}`, headSha: prNumber === 7 ? SHA_A : SHA_B }];
      },
    } as unknown as VerificationRecordDb;
    return { box: new StatusOutbox(ports, db), posted, gate };
  }

  it("keeps a queued status when the record can't say which run is newest", async () => {
    let busy = true;
    const { box, posted, gate } = outbox({ runsFail: () => busy });
    gate.fail = true;
    await box.post(run("r7", 7, SHA_A), "success", "Verified");
    gate.fail = false;
    await box.retry();
    expect(box.pending()).toBe(1);
    expect(posted).toEqual([]);
    busy = false;
    await box.retry();
    expect(posted).toEqual([{ sha: SHA_A, state: "success" }]);
    expect(box.pending()).toBe(0);
  });

  it("never sends an older status of a run after its newer one", async () => {
    const { box, posted, gate } = outbox();
    gate.fail = true;
    await box.post(run("r7", 7, SHA_A), "pending", "Verification running");
    await box.post(run("r8", 8, SHA_B), "pending", "Verification running");
    gate.fail = false;
    // The retry of r7 waits on GitHub; meanwhile r8 posts its result.
    const held = deferred();
    gate.hold = held.promise;
    const retry = box.retry();
    await box.post(run("r8", 8, SHA_B), "success", "Verified");
    held.release();
    await retry;
    expect(posted.filter((p) => p.sha === SHA_B)).toEqual([{ sha: SHA_B, state: "success" }]);
    expect(box.pending()).toBe(0);
  });

  it("never lets an ended run's result replace a newer run's status on the same commit", async () => {
    modeOn();
    await env.service.consider("p1", 7);
    await env.settle();
    // The old run's end waits on its reviewer's stop, after it left the active runs.
    const held = deferred();
    const stop = env.ports.sessions.stop;
    env.ports.sessions.stop = async (id) => {
      env.ports.sessions.stop = stop;
      await held.promise;
      return stop(id);
    };
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle(0);
    expect(runs().map((r) => r.state)).toEqual(["passed"]);
    // A request on the same head starts a newer run, which posts its pending status.
    expect((await env.service.request("p1", 7, "pm-1")).kind).toBe("started");
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "pending" });
    held.release();
    await env.settle(0);
    expect(env.state.posted.at(-1)).toMatchObject({ sha: SHA_A, state: "pending" });
    expect(env.state.posted.some((p) => p.state === "success")).toBe(false);
    expect(env.service.status.pending()).toBe(0);
  });

  it("sends nothing while the record can't say which run is latest on the commit", async () => {
    const { box, posted } = outbox({ runsFail: () => true });
    await box.post(run("r7", 7, SHA_A), "success", "Verified");
    expect(posted).toEqual([]);
    expect(box.pending()).toBe(1);
  });
});

describe("the audit's checkout", () => {
  const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" }) as ExecResult;
  const failed = (stderr: string): ExecResult => ({ code: 128, stdout: "", stderr }) as ExecResult;

  function git(script: (args: string[]) => ExecResult) {
    const calls: string[][] = [];
    const exec = (async (_cmd: string, args: string[]) => {
      calls.push(args);
      return script(args);
    }) as unknown as Exec;
    return { exec, calls };
  }

  it("says why the checkout couldn't be made, not that the commit is missing", async () => {
    const { exec } = git((args) =>
      args[0] === "worktree" ? failed("fatal: 'x' is already checked out") : ok(),
    );
    const res = await auditHead(exec, "/repo", SHA_A, async () => ({ ok: true, detail: "" }));
    expect(res).toMatchObject({ skipped: expect.stringMatching(/already checked out/) });
    expect(JSON.stringify(res)).not.toMatch(/isn't in this computer's copy/);
  });

  it("prunes the checkout's registration when git can't remove it", async () => {
    const { exec, calls } = git((args) => {
      if (args[0] === "rev-parse") return ok(`${SHA_A}\n`);
      if (args[0] === "worktree" && args[1] === "remove") return failed("fatal: busy");
      return ok();
    });
    const res = await auditHead(exec, "/repo", SHA_A, async () => ({ ok: true, detail: "clean" }));
    expect(res).toEqual({ ok: true, detail: "clean" });
    expect(calls.at(-1)).toEqual(["worktree", "prune"]);
  });
});
