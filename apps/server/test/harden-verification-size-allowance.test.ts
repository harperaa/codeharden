import { FactoryTuning, type Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { latestPerCheck } from "../src/harden/verification/record-db";
import {
  APPROVE,
  createVerificationEnv,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * A pull request over the size limit: a project manager allows it with a reason, the manager of
 * its session is asked before a person, and the allowance covers size only. The scripted pull
 * request has 12 changed lines, so a limit of 5 makes it too large.
 */

const REASON = "One generated client, it can't be split";
const ITEM = "inbox:harden-verify:p1:7";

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
const allow = (target: { number: number } | { sessionId: string }, by = "pm-1") =>
  env.service.allowLarge("p1", { ...target, reason: REASON }, by);
const allowances = () => env.service.db.records({ kinds: ["size.allowed"] }).map((r) => r.payload);
const check = (name: string) =>
  latestPerCheck(env.service.db.checks({ runId: runs().at(-1)?.id })).find((c) => c.check === name);
const preflight = () =>
  env.service.preflight("owner", {
    title: "Add a feature",
    body: "Does it.\n\n## Test results\n\nall pass",
  });

describe("a pull request over the size limit", () => {
  it("goes to the manager that started its session, not to a person", async () => {
    startedBy({ kind: "pm", id: "pm-1" });
    await env.settle();
    expect(runs().map((r) => r.state)).toEqual(["failed"]);
    expect(env.state.inbox).toEqual([]);
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.pm[0]).toMatchObject({ sessionId: "pm-1" });
    expect(env.state.pm[0]?.text).toContain("allow_large_pull_request");
    // Told once: nothing starts again on this head by itself.
    await env.settle(3);
    expect(runs()).toHaveLength(1);
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.started).toEqual([]);
  });

  it("goes to the project's manager for an automation's session", async () => {
    startedBy({ kind: "automation", id: "auto-1" });
    await env.settle();
    expect(env.state.pm.map((m) => m.sessionId)).toEqual([undefined]);
    expect(env.state.inbox).toEqual([]);
  });

  it("asks the person who started the session, and anyone's when no manager can be told", async () => {
    await env.settle();
    expect(runs().at(-1)?.state).toBe("needs_person");
    expect(env.state.inbox.map((i) => i.id)).toEqual([ITEM]);

    startedBy({ kind: "pm", id: "pm-1" });
    env.state.noPm = true;
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ headSha: SHA_B, state: "needs_person" });
    expect(env.state.inbox).toHaveLength(2);
  });

  it("goes on once a manager allows it, showing the size as allowed and why", async () => {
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
    expect(check("size")?.detail).toContain(`allowed by the PM: ${REASON}`);
    expect(allowances()).toMatchObject([
      { prNumber: 7, sessionId: "owner", allowedBy: "pm-1", reason: REASON, carriedFrom: null },
    ]);
    // A later head of the same pull request needs no second yes.
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ headSha: SHA_B, state: "running" });
  });

  it("starts again after a restart of the app, and while no reviewer is free", async () => {
    await env.settle();
    env.state.failRead = true;
    await expect(allow({ number: 7 })).rejects.toThrow("GitHub is down");
    env.state.failRead = false;
    // Recorded, then the app stops before a new run began.
    env.service.db.append({
      projectId: "p1",
      at: new Date(env.state.nowMs).toISOString(),
      kind: "size.allowed",
      payload: {
        id: "allowed-1",
        projectId: "p1",
        prNumber: 7,
        sessionId: "owner",
        reason: REASON,
        allowedBy: "pm-1",
        carriedFrom: null,
        at: new Date(env.state.nowMs).toISOString(),
      },
    });
    env.state.reviewerProvider = null;
    env.restart();
    await env.service.resume();
    await env.settle(2);
    expect(runs().map((r) => r.state)).toEqual(["needs_person", "running"]);
  });

  it("covers size only: a protected topic still needs a person", async () => {
    env.state.topics = ["payments"];
    env.state.pr = { ...env.state.pr, title: "Rework payments" };
    startedBy({ kind: "pm", id: "pm-1" });
    await env.settle();
    expect(runs().at(-1)?.state).toBe("needs_person");
    expect(await allow({ number: 7 })).not.toContain("starts again");
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await env.settle();
    expect(runs().at(-1)?.state).toBe("needs_person");
    expect(check("size")?.state).toBe("pass");
    expect(check("protected_paths")?.state).toBe("fail");
  });
});

describe("an allowance given at the preflight", () => {
  it("carries over to the pull request the session opens, and to that one only", async () => {
    startedBy({ kind: "pm", id: "pm-1" });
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
      allowedBy: "pm-1",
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
    await expect(allow({ number: 7 }, "owner")).rejects.toThrow("your own pull request");
    await expect(allow({ sessionId: "owner" }, "owner")).rejects.toThrow("your own pull request");
    expect(allowances()).toEqual([]);
  });

  it("refuses an unknown session, a closed pull request and a factory item's", async () => {
    await expect(allow({ sessionId: "nobody" })).rejects.toThrow("No session nobody");
    env.state.factoryItem = { title: "Item", stage: "verifying", checks: [] };
    await expect(allow({ number: 7 })).rejects.toThrow("factory_allow_large_change");
    env.state.factoryItem = null;
    env.state.pr = { ...env.state.pr, state: "merged" };
    await expect(allow({ number: 7 })).rejects.toThrow("#7 is merged");
    expect(allowances()).toEqual([]);
  });
});
