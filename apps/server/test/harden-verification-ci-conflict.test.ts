import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APPROVE,
  createVerificationEnv,
  passing,
  SHA_A,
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
    expect(env.state.messages[0]?.text).toContain("Merge conflicts with `main`");
    expect(env.state.messages[0]?.text).toContain("Merge `origin/main` into the branch");
    expect(env.state.inbox).toEqual([]);
  });

  it("tells the PM that asked, without a fix round", async () => {
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("failed");
    expect(env.state.pm[0]).toMatchObject({ sessionId: "pm-1" });
    expect(env.state.pm[0]?.text).toContain("Merge conflicts with `main`");
    expect(env.state.messages).toEqual([]);
  });

  it("finds a conflict that came after the run started", async () => {
    atStart = "mergeable";
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "conflict" });
  });

  it("still asks a person when the pull request merges cleanly", async () => {
    atStart = "mergeable";
    env.state.mergeable = "mergeable";
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("needs_person");
    expect(ciCheck()).toMatchObject({ state: "fail", cause: "ci_not_started" });
  });

  it("waits one more grace period while GitHub computes it, then asks a person", async () => {
    atStart = "mergeable";
    env.state.mergeable = "unknown";
    await env.service.request("p1", 7, "pm-1");
    await reviewed();
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("running");
    env.minutes(5);
    await env.settle();
    expect(lastRun()?.state).toBe("needs_person");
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
