import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RESTART_RECHECK_MS } from "../src/harden/verification/restart-review";
import {
  APPROVE,
  CHANGES,
  createVerificationEnv,
  SHA_A,
  SHA_B,
  type VerificationEnv,
} from "./support/verification-env";

/** A review handed to a person because no provider could take it, started again once one can. */

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
});
afterEach(() => env.close());

const runs = () => env.service.db.runs();
const inboxOpen = () => env.ports.inboxOpen?.("inbox:harden-verify:p1:7");

/** No provider can work for the whole wait, so the run ends with a person. */
async function handOver() {
  env.state.reviewerProvider = null;
  await env.settle();
  env.minutes(30);
  await env.settle();
  expect(runs().at(-1)?.state).toBe("needs_person");
}

async function requestedAndHandedOver() {
  env.state.reviewerProvider = null;
  await env.service.request("p1", 7, "pm-1");
  await handOver();
}

describe("a review no provider could take", () => {
  it("starts again by itself once a provider can work, and tells the PM that asked", async () => {
    await requestedAndHandedOver();
    expect(env.state.inbox[0]?.body).toContain("starts again by itself");
    env.minutes(120);
    await env.settle(3);
    expect(runs()).toHaveLength(1);

    env.state.reviewerProvider = "codex";
    await env.settle(2);
    expect(runs()).toHaveLength(2);
    expect(runs()[1]).toMatchObject({
      trigger: "retry",
      headSha: SHA_A,
      previousRunId: runs()[0]?.id,
      requestedBy: { kind: "pm", sessionId: "pm-1" },
    });
    expect(inboxOpen()).toBe(true);
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs()[1]?.state).toBe("passed");
    expect(inboxOpen()).toBe(false);
    expect(env.state.pm.map((m) => m.sessionId)).toEqual(["pm-1", "pm-1"]);
  });

  it("does so once per head, across a restart of the app, and again on a new head", async () => {
    await requestedAndHandedOver();
    env.state.reviewerProvider = "codex";
    await env.settle();
    env.state.reviewerProvider = null;
    // The restarted run loses its reviewer twice over: nobody can take it, so a person is asked.
    env.state.busy.delete(env.reviewer());
    env.state.failures.set(env.reviewer(), "usage limit");
    await env.settle();
    env.minutes(5);
    await env.settle(2);
    env.minutes(30);
    await env.settle();
    expect(runs().map((r) => r.state)).toEqual(["needs_person", "needs_person"]);
    expect(env.state.inbox.at(-1)?.body).toContain("asks for verification again");

    env.state.reviewerProvider = "codex";
    env.restart();
    await env.service.resume();
    env.minutes(60);
    await env.settle(3);
    expect(runs()).toHaveLength(2);

    env.state.pr = { ...env.state.pr, headSha: SHA_B };
    await requestedAndHandedOver();
    env.state.reviewerProvider = "codex";
    await env.settle();
    expect(runs().map((r) => r.trigger)).toEqual(["request", "retry", "request", "retry"]);
  });

  it("never gives a requested run a fix round when it starts again, even with the mode on", async () => {
    await requestedAndHandedOver();
    env.state.reviewerProvider = "codex";
    env.service.setMode("p1", true);
    await env.settle(2);
    await env.service.submitReview(env.reviewer(), CHANGES);
    await env.settle();
    expect(runs().map((r) => r.state)).toEqual(["needs_person", "failed"]);
    expect(env.state.messages).toEqual([]);
    expect(inboxOpen()).toBe(false);
  });

  it("tells the PM that asked when the app restarted during the second run", async () => {
    await requestedAndHandedOver();
    env.state.reviewerProvider = "codex";
    await env.settle(2);
    env.restart();
    await env.service.resume();
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(runs().map((r) => r.state)).toEqual(["needs_person", "passed"]);
    expect(env.state.pm.at(-1)?.sessionId).toBe("pm-1");
  });

  it("starts a mode run again only while the mode is on", async () => {
    env.service.setMode("p1", true);
    await handOver();
    env.service.setMode("p1", false);
    env.state.reviewerProvider = "codex";
    await env.settle(2);
    expect(runs()).toHaveLength(1);
    env.service.setMode("p1", true);
    await env.settle(2);
    expect(runs()[1]).toMatchObject({ trigger: "retry", requestedBy: { kind: "mode" } });
  });

  it("looks again later when the pull request doesn't qualify or can't be read now", async () => {
    env.service.setMode("p1", true);
    await handOver();
    env.state.pr = { ...env.state.pr, draft: true };
    env.state.reviewerProvider = "codex";
    await env.settle(2);
    expect(runs()).toHaveLength(1);
    env.state.pr = { ...env.state.pr, draft: false };
    env.state.failRead = true;
    env.state.nowMs += RESTART_RECHECK_MS;
    await env.settle(2);
    expect(runs()).toHaveLength(1);
    env.state.failRead = false;
    env.state.nowMs += RESTART_RECHECK_MS;
    await env.settle(2);
    expect(runs()).toHaveLength(2);
  });

  it("leaves a closed pull request, and a run a person is needed for otherwise, alone", async () => {
    await requestedAndHandedOver();
    env.state.pr = { ...env.state.pr, state: "closed" };
    env.state.reviewerProvider = "codex";
    await env.settle(2);
    expect(runs()).toHaveLength(1);
    env.state.pr = { ...env.state.pr, state: "open", headSha: SHA_B };
    // Two reviewers that failed: a provider was there, so nothing starts again.
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    for (let i = 0; i < 2; i++) {
      env.state.busy.delete(env.reviewer());
      env.state.failures.set(env.reviewer(), "The model isn't available");
      await env.settle();
      env.minutes(5);
      await env.settle(2);
    }
    expect(runs().at(-1)?.state).toBe("needs_person");
    env.minutes(60);
    await env.settle(3);
    expect(runs()).toHaveLength(2);
  });
});
