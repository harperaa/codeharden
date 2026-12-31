import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APPROVE,
  createVerificationEnv,
  failing,
  passing,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/** CI on a pull request that conflicts with its base branch: GitHub starts none until it doesn't. */

let env: VerificationEnv;
/** What the details read at the run's start say; `state.mergeable` is GitHub's answer now. */
let atStart: "mergeable" | "conflicting";
beforeEach(() => {
  env = createVerificationEnv();
  atStart = "conflicting";
  const details = env.ports.github.details;
  env.ports.github.details = async (...args) => ({
    ...(await details(...args)),
    mergeable: atStart,
  });
  env.state.mergeable = "conflicting";
  // The project's list says `test` (from the merged heads); this head has no check at all.
  env.state.checks.set(SHA_A, { runs: [], statuses: [] });
});
afterEach(() => env.close());

const lastRun = () => env.service.db.runs().at(-1);
const ciCheck = () =>
  env.service.db
    .checks({ runId: lastRun()?.id })
    .filter((c) => c.check === "ci")
    .at(-1);

async function reviewed() {
  await env.settle();
  await env.service.submitReview(env.reviewer(), APPROVE);
  await env.settle();
}

describe("a listed CI check missing on a conflicting pull request", () => {
  it("gives the author a fix round that says to merge the base in, and asks no person", async () => {
    env.service.setMode("p1", true);
    await reviewed();
    expect(lastRun()?.state).toBe("running");
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "conflict" });
    expect(env.state.messages).toHaveLength(1);
    expect(env.state.messages[0]).toMatchObject({ sessionId: "owner" });
    expect(env.state.messages[0]?.text).toContain("Conflicts with `main`, so CI can't run");
    expect(env.state.messages[0]?.text).toContain("Merge `origin/main` into the branch");
    expect(env.state.inbox).toEqual([]);
  });

  /** A requested run on the current head, until the grace is over and it ended. */
  async function requested() {
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
  }

  it("tells the PM that asked and the session that opened it, once per head", async () => {
    await requested();
    expect(env.state.pm[0]).toMatchObject({ sessionId: "pm-1" });
    expect(env.state.pm[0]?.text).toContain("Conflicts with `main`, so CI can't run");
    expect(env.state.messages.map((m) => m.sessionId)).toEqual(["owner"]);
    expect(env.state.messages[0]?.text).not.toContain("fix round");
    expect(env.state.posted.at(-1)?.state).toBe("failure");
    await requested();
    expect(env.state.pm).toHaveLength(2);
    expect(env.state.messages).toHaveLength(1);
    expect(env.state.inbox).toEqual([]);
  });

  it("tells the PM when the session can't work but holds the branch, else a person", async () => {
    env.state.stopped.push("owner");
    env.service.setMode("p1", true);
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.inbox).toEqual([]);

    env.state.noPm = true;
    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    env.state.checks.set(SHA_B, { runs: [], statuses: [] });
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("needs_person");
    expect(env.state.inbox).toHaveLength(1);
  });

  it("asks a person once when the conflict stands for two hours, until a new head", async () => {
    await requested();
    env.minutes(119);
    await env.settle();
    expect(env.state.inbox).toEqual([]);
    env.minutes(1);
    env.state.busy.add("owner");
    await env.settle();
    expect(env.state.inbox).toEqual([]);
    env.state.busy.delete("owner");
    await env.settle(2);
    expect(env.state.inbox).toHaveLength(1);
    const id = env.state.inbox[0]?.id as string;
    env.ports.closeInbox(id, "a person dismissed it");
    await env.settle(2);
    expect(env.state.inbox).toHaveLength(1);
  });

  it("asks nobody about a conflict that is gone", async () => {
    await requested();
    env.state.mergeable = "mergeable";
    env.minutes(180);
    await env.settle(2);
    expect(env.state.inbox).toEqual([]);
  });

  it("finds a conflict that came after the run started", async () => {
    atStart = "mergeable";
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "conflict" });
  });

  it("ends not verified when the pull request merges cleanly", async () => {
    atStart = "mergeable";
    env.state.mergeable = "mergeable";
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("not_verified");
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "ci_not_started" });
  });

  it("waits one more grace period while GitHub computes it, then gives up", async () => {
    atStart = "mergeable";
    env.state.mergeable = "unknown";
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("running");
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("not_verified");
  });
});

describe("a person's item about an older head", () => {
  /**
   * On a pull request that merges cleanly: CI failed with no fix round left, or it never came and
   * there is no PM to tell.
   */
  async function personAsked(state: "needs_person" | "not_verified" = "needs_person") {
    atStart = "mergeable";
    env.state.mergeable = "mergeable";
    env.state.noPm = true;
    if (state === "needs_person") {
      env.state.tuning = { ...env.state.tuning, maxFixAttempts: 0 };
      env.state.checks.set(SHA_A, failing());
    }
    env.service.setMode("p1", true);
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe(state);
    expect(env.state.inbox).toHaveLength(1);
    expect(env.state.closedInbox).toEqual([]);
  }

  it.each(["needs_person", "not_verified"] as const)(
    "resolves when a new head arrives, which stays unverified: %s",
    async (state) => {
      await personAsked(state);
      env.state.pr = { ...env.state.pr, headSha: SHA_B };
      await env.settle(2);
      expect(env.state.closedInbox).toEqual([
        { id: "inbox:harden-verify:p1:7", note: "A new head was pushed" },
      ]);
      expect(env.state.posted.filter((p) => p.state === "success")).toEqual([]);
    },
  );

  it("stays while GitHub still has the head it is about, or can't say", async () => {
    await personAsked();
    const openPrs = env.ports.github.openPrs;
    // The synced list says another head than GitHub does.
    env.ports.github.openPrs = (id) => openPrs(id).map((p) => ({ ...p, headSha: SHA_B }));
    await env.settle(2);
    env.state.failRead = true;
    await env.settle(2);
    expect(env.state.closedInbox).toEqual([]);
  });
});

describe("a pull request that conflicted when its run started", () => {
  it("doesn't wait for good when CI had passed", async () => {
    env.state.checks.set(SHA_A, passing());
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    expect(lastRun()?.state).toBe("running");
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "conflict" });
  });

  it("passes once the conflict is gone", async () => {
    env.state.checks.set(SHA_A, passing());
    env.state.mergeable = "mergeable";
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
  });
});
