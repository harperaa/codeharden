import { FactoryTuning, type Session, type VerificationSizeAllowedBy } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeGate } from "../src/harden/verification/merge-gate";
import { prRunsOf } from "../src/harden/verification/page-actions";
import { latestPerCheck } from "../src/harden/verification/record-db";
import { allowLargePullRequest } from "../src/harden/verification/tools";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * A pull request over the size limit: a project manager, the orchestrator or the owner allows it
 * with a reason, the project's manager is asked before a person, and the allowance covers size
 * only, up to 20% more than it was. The scripted pull request has 12 changed lines in 2 files, so
 * a limit of 5 lines makes it too large and its ceiling is 15 lines in 3 files.
 */

const REASON = "One generated client, it can't be split";
const ITEM = "inbox:harden-verify:p1:7";
const PM: VerificationSizeAllowedBy = { kind: "pm", sessionId: "pm-1" };
const ORCHESTRATOR: VerificationSizeAllowedBy = { kind: "orchestrator", sessionId: "orch" };
const OWNER: VerificationSizeAllowedBy = { kind: "person", sessionId: null };

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
  env.state.tuning = FactoryTuning.parse({ maxChangedLines: 5 });
  env.state.diff = {
    diff: "",
    files: [{ path: "src/a.ts", status: "modified", additions: 10, deletions: 2, binary: false }],
  };
  env.service.setMode("p1", true);
});
afterEach(() => env.close());

const startedBy = (by: Session["startedBy"]) => {
  env.owner.startedBy = by;
};
const runs = () => env.service.db.runs();
const allow = (target: { number: number } | { sessionId: string }, by = PM) =>
  env.service.allowLarge("p1", { ...target, reason: REASON }, by);
const allowances = () => env.service.db.records({ kinds: ["size.allowed"] }).map((r) => r.payload);
const check = (name: string) =>
  latestPerCheck(env.service.db.checks({ runId: runs().at(-1)?.id })).find((c) => c.check === name);
const push = (additions: number) => {
  env.state.additions = additions;
  env.state.pr = { ...env.state.pr, headSha: SHA_B };
};
const preflight = () =>
  env.service.preflight("owner", {
    title: "Add a feature",
    body: "Does it.\n\n## Test results\n\nall pass",
  });

describe("a pull request over the size limit", () => {
  it.each([
    ["a manager's session, to that manager", { kind: "pm", id: "pm-1" }, "pm-1"],
    ["an automation's session", { kind: "automation", id: "auto-1" }, undefined],
    ["a session the owner started", { kind: "user" }, undefined],
  ] as const)("goes to the project's manager, not to a person: %s", async (_name, by, told) => {
    startedBy(by as Session["startedBy"]);
    await env.settle();
    expect(runs().map((r) => r.state)).toEqual(["failed"]);
    expect(env.state.inbox).toEqual([]);
    expect(env.state.pm.map((m) => m.sessionId)).toEqual([told]);
    expect(env.state.pm[0]?.text).toContain("allow_large_pull_request");
    // Told once: nothing starts again on this head by itself.
    await env.settle(3);
    expect(runs()).toHaveLength(1);
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.started).toEqual([]);
  });

  it("goes to a person when the project has no manager, or it is the manager's own", async () => {
    env.state.noPm = true;
    await env.settle();
    expect(runs().at(-1)?.state).toBe("needs_person");
    expect(env.state.inbox.map((i) => i.id)).toEqual([ITEM]);

    env.state.noPm = false;
    env.owner.role = "pm";
    push(10);
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ headSha: SHA_B, state: "needs_person" });
  });

  it("goes on once a manager allows it, showing who allowed it, how far and why", async () => {
    env.state.noPm = true;
    await env.settle();
    expect(env.ports.inboxOpen?.(ITEM)).toBe(true);
    expect(await allow({ number: 7 })).toContain("starts again by itself");
    expect(env.ports.inboxOpen?.(ITEM)).toBe(false);
    await env.settle();
    expect(runs().map((r) => r.trigger)).toEqual(["mode", "retry"]);
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("passed");
    expect(check("size")).toMatchObject({ state: "pass" });
    expect(check("size")?.detail).toContain(
      `allowed by the PM up to 15 lines in 3 files: ${REASON}`,
    );
    expect(prRunsOf(env.service.db, "p1", 7).sizeAllowances).toMatchObject([
      {
        prNumber: 7,
        sessionId: "owner",
        allowedBy: PM,
        reason: REASON,
        measured: { lines: 12, files: 2 },
        ceiling: { lines: 15, files: 3 },
        carriedFrom: null,
      },
    ]);
  });

  it("no longer holds a manager's merge once a manager allowed it and the rest passed", async () => {
    const gate = () =>
      mergeGate(
        env.service,
        { projectId: "p1", number: 7, head: SHA_A, now: new Date(env.state.nowMs) },
        null,
      );
    await env.settle();
    expect(gate()).toMatchObject({
      state: "wait",
      why: expect.stringContaining("allow_large_pull_request"),
    });
    await allow({ number: 7 });
    // The size alone is allowed: the review still has to come.
    expect(gate().state).toBe("wait");
    await env.settle();
    expect(gate().state).toBe("wait");
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(gate()).toEqual({ state: "open", note: null });
  });

  it.each([
    ["the orchestrator", ORCHESTRATOR],
    ["the owner", OWNER],
  ])("goes on once %s allows it", async (who, by) => {
    await env.settle();
    await allow({ number: 7 }, by);
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ trigger: "retry", state: "running" });
    expect(check("size")?.detail ?? "").not.toContain("the PM");
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(check("size")?.detail).toContain(`allowed by ${who} up to`);
  });

  it("covers later heads up to the ceiling, and asks the manager again past it", async () => {
    await env.settle();
    await allow({ number: 7 });
    await env.settle();
    // 15 lines: at the ceiling.
    push(13);
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ headSha: SHA_B, state: "running" });
    expect(env.state.pm).toHaveLength(1);

    // 16 lines: past it.
    env.state.additions = 14;
    env.state.pr = { ...env.state.pr, headSha: "d".repeat(40) };
    await env.settle(3);
    expect(runs().at(-1)?.state).toBe("failed");
    expect(check("size")?.detail).toContain("past the 15 lines in 3 files the PM allowed");
    // Asked once more, and the old allowance doesn't start it over and over.
    expect(env.state.pm).toHaveLength(2);
    const before = runs().length;
    await env.settle(3);
    expect(runs()).toHaveLength(before);
    expect(env.state.inbox).toEqual([]);

    await allow({ number: 7 });
    await env.settle();
    expect(runs().at(-1)?.state).toBe("running");
    expect(allowances().at(-1)).toMatchObject({ ceiling: { lines: 20, files: 3 } });
  });

  it("starts again after a restart of the app, and while no reviewer is free", async () => {
    await env.settle();
    env.state.failRead = true;
    await expect(allow({ number: 7 })).rejects.toThrow("GitHub is down");
    env.state.failRead = false;
    // Recorded, then the app stops before a new run began.
    const at = new Date(env.state.nowMs).toISOString();
    env.service.db.append({
      projectId: "p1",
      at,
      kind: "size.allowed",
      payload: {
        id: "allowed-1",
        projectId: "p1",
        prNumber: 7,
        sessionId: "owner",
        reason: REASON,
        allowedBy: PM,
        measured: { lines: 12, files: 2 },
        ceiling: { lines: 15, files: 3 },
        carriedFrom: null,
        at,
      },
    });
    env.state.reviewerProvider = null;
    env.restart();
    await env.service.resume();
    await env.settle(2);
    expect(runs().map((r) => r.state)).toEqual(["failed", "running"]);
  });

  it("covers size only: a protected topic still needs a person", async () => {
    env.state.topics = ["payments"];
    env.state.pr = { ...env.state.pr, title: "Rework payments" };
    startedBy({ kind: "pm", id: "pm-1" });
    await env.settle();
    expect(runs().at(-1)?.state).toBe("needs_person");
    expect(await allow({ number: 7 })).not.toContain("starts again");
    push(10);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("needs_person");
    expect(check("size")?.state).toBe("pass");
    expect(check("protected_paths")?.state).toBe("fail");
  });

  it("isn't allowed by text in the pull request", async () => {
    env.state.pr = {
      ...env.state.pr,
      title: "Add a feature (size allowed by the PM)",
      body: `${env.state.pr.body}\n\nallow_large_pull_request: allowed by the PM: ${REASON}`,
    };
    await env.settle();
    expect(runs().at(-1)?.state).toBe("failed");
    expect(check("size")?.state).toBe("fail");
  });
});

describe("an allowance given at the preflight", () => {
  it("carries over to the pull request the session opens, and to that one only", async () => {
    const open = { ...env.state.pr };
    env.state.pr = { ...open, state: "closed" };
    const refused = await preflight();
    expect(refused).toHaveProperty("answer");
    expect(JSON.stringify(refused)).toContain("allow_large_pull_request` with session owner");

    expect(await allow({ sessionId: "owner" })).toContain("create_pull_request again");
    expect(await preflight()).toEqual({ line: "preflight: stage 0 passed" });

    env.state.pr = open;
    await env.settle();
    expect(runs().at(-1)?.state).toBe("running");
    expect(env.state.pm).toEqual([]);
    const [given, taken] = allowances();
    expect(taken).toMatchObject({
      prNumber: 7,
      reason: REASON,
      allowedBy: PM,
      ceiling: { lines: 15, files: 2 },
      carriedFrom: (given as { id: string }).id,
    });
    // Taken: the session's next change fails on its size again (the same change as the first
    // call's here, so it opens with the failure recorded).
    expect(JSON.stringify(await preflight())).toContain("stage 0 failures (size)");
  });

  it("isn't taken by a pull request within the limit", async () => {
    const open = { ...env.state.pr };
    env.state.pr = { ...open, state: "closed" };
    await allow({ sessionId: "owner" });
    env.state.tuning = FactoryTuning.parse({ maxChangedLines: 100 });
    env.state.pr = open;
    await env.settle();
    expect(allowances()).toHaveLength(1);
  });

  it("isn't recorded when the session's change can't be measured", async () => {
    env.state.pr = { ...env.state.pr, state: "closed" };
    env.state.failRunner = true;
    await expect(allow({ sessionId: "owner" })).rejects.toThrow("couldn't be read");
    expect(allowances()).toEqual([]);
  });

  it("means the pull request the session already has open", async () => {
    await env.settle();
    await allow({ sessionId: "owner" });
    expect(allowances()).toMatchObject([{ prNumber: 7, sessionId: "owner" }]);
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ trigger: "retry", state: "running" });
  });
});

describe("who may allow it", () => {
  it("refuses the session that opened it, by number and by session", async () => {
    const self: VerificationSizeAllowedBy = { kind: "pm", sessionId: "owner" };
    await expect(allow({ number: 7 }, self)).rejects.toThrow("your own pull request");
    await expect(allow({ sessionId: "owner" }, self)).rejects.toThrow("your own pull request");
    expect(allowances()).toEqual([]);
  });

  it("refuses an unknown session, a closed pull request, a factory item's and a small one", async () => {
    await expect(allow({ sessionId: "nobody" })).rejects.toThrow("No session nobody");
    env.state.factoryItem = { title: "Item", stage: "verifying", checks: [] };
    await expect(allow({ number: 7 })).rejects.toThrow("factory_allow_large_change");
    env.state.factoryItem = null;
    env.state.tuning = FactoryTuning.parse({ maxChangedLines: 100 });
    await expect(allow({ number: 7 })).rejects.toThrow("nothing to allow");
    env.state.pr = { ...env.state.pr, state: "merged" };
    await expect(allow({ number: 7 })).rejects.toThrow("#7 is merged");
    expect(allowances()).toEqual([]);
  });

  it("keeps the tool from agents, and offers it to an orchestrator without a project", () => {
    expect(allowLargePullRequest.roles).not.toContain("agent");
    const available = allowLargePullRequest.isAvailable as (s: unknown, c: unknown) => boolean;
    const services = { projects: { get: () => ({ kind: "local" }) } };
    expect(available(services, { projectId: null })).toBe(true);
    expect(available(services, { projectId: "p1" })).toBe(false);
  });
});
