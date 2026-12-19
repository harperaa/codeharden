import type { VerificationFixRound } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UNKNOWN_GIVE_UP_MS, UPDATE_SETTLE_MS } from "../src/harden/verification/keep-mergeable";
import {
  APPROVE,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/**
 * Keeping verified pull requests mergeable after a merge (phase 4b,
 * `docs/codeharden-verification-design.md` §3.1, "After a merge").
 */

const MERGE_SHA = "e".repeat(40);
const SHA_C = "c".repeat(40);

describe("after a merge into the default branch", () => {
  let env: VerificationEnv;
  beforeEach(() => {
    env = createVerificationEnv();
    env.service.setMode("p1", true);
  });
  afterEach(() => env.close());

  const runs = () => env.service.db.runs({ projectId: "p1", prNumber: 7 });
  /** Each update as it now stands, in the order they started. */
  const updates = () => {
    const byId = new Map<string, VerificationFixRound>();
    for (const r of env.service.db.records({
      projectId: "p1",
      kinds: ["fix.started", "fix.finished"],
    })) {
      const f = r.payload as VerificationFixRound;
      if (f.kind === "update") byId.set(f.id, f);
    }
    return [...byId.values()];
  };
  const fixRounds = () =>
    env.service.db
      .records({ projectId: "p1", kinds: ["fix.started"] })
      .filter((r) => (r.payload as { kind: string }).kind === "fix");
  const updateMessages = () => env.state.messages.filter((m) => m.text.includes("Bring it up to"));
  /** #7 verified on its head. */
  const verify = async () => {
    await env.service.consider("p1", 7);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("passed");
  };
  /** #9 merges into `base`. */
  const merge = async (base = "main") => {
    env.state.merged.set(9, {
      title: "Other",
      body: "",
      mergeSha: MERGE_SHA,
      baseBranch: base,
      headSha: "d".repeat(40),
    });
    env.service.onEvent("pr.merged", { projectId: "p1", number: 9 });
    await env.settle();
  };

  it("asks the owning session once to bring a verified pull request that conflicts up to date, using no fix round", async () => {
    await verify();
    env.state.mergeable = "conflicting";
    await merge();
    expect(updateMessages()).toHaveLength(1);
    expect(updateMessages()[0]).toMatchObject({ sessionId: "owner" });
    expect(updateMessages()[0]?.text).toContain("merge `origin/main` into `codeden/feature`");
    expect(updateMessages()[0]?.text).toContain("don't rebase or force-push");
    expect(fixRounds()).toEqual([]);
    expect(updates()).toMatchObject([
      {
        kind: "update",
        round: null,
        failures: [],
        fixer: { kind: "owning_session", sessionId: "owner" },
        update: { mergedPr: 9, mergeSha: MERGE_SHA, base: "main", fromHead: SHA_A, attempt: 1 },
      },
    ]);
    // While the session works on it, nothing more is asked.
    env.state.busy.add("owner");
    env.minutes(10);
    await env.settle(3);
    expect(updateMessages()).toHaveLength(1);
  });

  it("leaves a verified pull request that only fell behind alone", async () => {
    await verify();
    env.state.mergeable = "mergeable";
    await merge();
    await env.settle(2);
    expect(env.state.mergeabilityReads).toBe(1);
    expect(updates()).toEqual([]);
    expect(updateMessages()).toEqual([]);
  });

  it("reads nothing after a merge into another branch", async () => {
    await verify();
    env.state.mergeable = "conflicting";
    await merge("release");
    expect(env.state.mergeabilityReads).toBe(0);
    expect(updates()).toEqual([]);
  });

  it("never carries the verified state to a head pushed since: no update for it", async () => {
    await verify();
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    env.state.mergeable = "conflicting";
    await merge();
    expect(updates()).toEqual([]);
    expect(updateMessages()).toEqual([]);
  });

  it("never updates a pull request whose head GitHub now says is in a fork", async () => {
    await verify();
    env.state.pr = { ...env.state.pr, headRepo: "someone/p1" };
    env.state.linked = false;
    env.state.mergeable = "conflicting";
    await merge();
    await env.settle(2);
    expect(updates()).toEqual([]);
    expect(updateMessages()).toEqual([]);
    expect(env.state.started.filter((s) => s.kind === "fix")).toEqual([]);
  });

  it("never updates a pull request retargeted away from the default branch", async () => {
    await verify();
    env.state.pr = { ...env.state.pr, baseBranch: "release" };
    env.state.mergeable = "conflicting";
    await merge();
    await env.settle(2);
    expect(updates()).toEqual([]);
    expect(updateMessages()).toEqual([]);
  });

  it("never follows a run made on request, which gets no fix round either", async () => {
    env.service.setMode("p1", false);
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs().at(-1)).toMatchObject({ trigger: "request", state: "passed" });
    env.service.setMode("p1", true);
    env.state.linked = false;
    env.state.mergeable = "conflicting";
    await merge();
    await env.settle(2);
    expect(env.state.mergeabilityReads).toBe(0);
    expect(updates()).toEqual([]);
    expect(env.state.started.filter((s) => s.kind === "fix")).toEqual([]);
  });

  it("reads GitHub's unknown again, then updates once it says conflicting", async () => {
    await verify();
    env.state.mergeable = "unknown";
    await merge();
    expect(updates()).toEqual([]);
    env.state.mergeable = "conflicting";
    await env.settle();
    expect(updateMessages()).toHaveLength(1);
  });

  it("stops reading a mergeability GitHub never computes", async () => {
    await verify();
    env.state.mergeable = "unknown";
    await merge();
    env.minutes(UNKNOWN_GIVE_UP_MS / 60_000 + 1);
    await env.settle();
    const reads = env.state.mergeabilityReads;
    await env.settle(2);
    expect(env.state.mergeabilityReads).toBe(reads);
  });

  it("verifies the update's new head in full, and closes the update when that run ends", async () => {
    await verify();
    env.state.mergeable = "conflicting";
    await merge();
    // The session merged the base in and pushed: the new head merges cleanly.
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    env.state.mergeable = "mergeable";
    await env.settle();
    expect(runs().map((r) => [r.headSha, r.trigger])).toEqual([
      [SHA_A, "mode"],
      [SHA_B, "push"],
    ]);
    expect(runs().at(-1)?.state).toBe("running");
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs().at(-1)?.state).toBe("passed");
    expect(updates().at(-1)).toMatchObject({ outcome: "pushed", newHead: SHA_B });
    expect(updateMessages()).toHaveLength(1);
  });

  it("goes to a person with cause conflict after two updates for the same merge", async () => {
    await verify();
    env.state.mergeable = "conflicting";
    await merge();
    // Attempt 1 pushed a head that still conflicts: a second attempt.
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await env.settle();
    expect(updateMessages()).toHaveLength(2);
    expect(updateMessages()[1]?.text).toContain("attempt 2 of 2");
    // Attempt 2 ends without a push (the session went idle): a person, once.
    env.minutes(UPDATE_SETTLE_MS / 60_000 + 1);
    await env.settle();
    expect(env.state.inbox.at(-1)).toMatchObject({
      id: "inbox:harden-verify-update:p1:7",
      body: expect.stringContaining("cause: conflict"),
    });
    expect(env.state.pm.at(-1)?.text).toContain("2 updates didn't resolve it");
    expect(updates().map((u) => u.fixer.kind)).toEqual([
      "owning_session",
      "owning_session",
      "person",
    ]);
    expect(fixRounds()).toEqual([]);
    const told = env.state.pm.length;
    env.minutes(30);
    await env.settle(3);
    expect(updateMessages()).toHaveLength(2);
    expect(env.state.pm.length).toBe(told);
  });

  it("starts a fixer on the head branch when the owning session is gone", async () => {
    await verify();
    env.state.linked = false;
    env.state.mergeable = "conflicting";
    await merge();
    const fixer = env.state.started.at(-1);
    expect(fixer).toMatchObject({ kind: "fix", headBranch: "codeden/feature" });
    expect(fixer?.brief).toContain("Bring it up to date");
    expect(updates()).toMatchObject([{ fixer: { kind: "fixer_session" } }]);
  });

  it("judges an update still open after a restart", async () => {
    await verify();
    env.state.mergeable = "conflicting";
    await merge();
    env.restart();
    env.state.pr = { ...env.state.pr, headSha: SHA_C };
    await env.settle();
    // The restarted service found the open update, saw it pushed and still conflicting.
    expect(updates()).toMatchObject([
      { outcome: "pushed", newHead: SHA_C, update: { attempt: 1 } },
      { outcome: null, update: { attempt: 2, fromHead: SHA_C } },
    ]);
  });
});
