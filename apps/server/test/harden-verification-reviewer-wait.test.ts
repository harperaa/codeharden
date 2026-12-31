import { FactoryTuning } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  pickForVerification,
  type ReviewerPickDeps,
} from "../src/harden/verification/reviewer-pick";
import type { Unavailable } from "../src/services/factory/availability";
import {
  APPROVE,
  createVerificationEnv,
  T0_MS,
  type VerificationEnv,
} from "./support/verification-env";

/** A verification run no provider can review (yet): said, retried, and never waiting for good. */

let env: VerificationEnv;
beforeEach(() => {
  env = createVerificationEnv();
});
afterEach(() => env.close());

const lastRun = () => env.service.db.runs().at(-1);

describe("a run without a reviewer", () => {
  it("says why it waits, and ends not verified with that reason once the time is up", async () => {
    env.state.reviewerProvider = null;
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    expect(env.service.get("p1", 7).live).toEqual({
      reviewerSession: null,
      waiting: "no review provider is available",
    });
    env.minutes(29);
    await env.settle();
    expect(lastRun()?.state).toBe("running");
    env.minutes(1);
    await env.settle();
    expect(lastRun()?.state).toBe("not_verified");
    const review = env.service.db
      .checks({ runId: lastRun()?.id })
      .find((c) => c.check === "review");
    expect(review).toMatchObject({ state: "fail", cause: "provider_unavailable" });
    // The one that asked is told; the owner isn't asked anything.
    expect(env.state.pm).toHaveLength(1);
    expect(env.state.pm[0]?.text).toContain("no review provider is available");
    expect(env.state.inbox).toEqual([]);
    expect(env.state.started).toEqual([]);
  });

  it("tries a provider that was only skipped after ten minutes, and shows its reviewer", async () => {
    env.state.reviewerProvider = null;
    env.state.retryProvider = "claude";
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    env.minutes(9);
    await env.settle();
    expect(env.state.started).toEqual([]);
    env.minutes(1);
    await env.settle();
    expect(env.state.started[0]).toMatchObject({ kind: "review", provider: "claude" });
    const { run, live } = env.service.get("p1", 7);
    expect(run?.reviewerUsed).toMatchObject({ provider: "claude" });
    expect(live).toEqual({ reviewerSession: env.reviewer(), waiting: null });
    // The wait is over: a long review isn't cut off by it.
    env.minutes(60);
    await env.settle();
    await env.service.submitReview(env.reviewer(), APPROVE);
    await env.settle();
    expect(lastRun()?.state).toBe("passed");
  });

  it("replaces a reviewer that failed without waiting out the stall, and names the failure", async () => {
    await env.service.request("p1", 7, "pm-1");
    await env.settle();
    const fail = async () => {
      env.state.busy.delete(env.reviewer());
      env.state.failures.set(env.reviewer(), "The model isn't available");
      await env.settle();
      env.minutes(5);
      await env.settle(2);
    };
    const first = env.reviewer();
    await fail();
    expect(env.state.stopped).toContain(first);
    expect(env.state.messages).toEqual([]);
    expect(env.reviewer()).not.toBe(first);
    await fail();
    expect(lastRun()?.state).toBe("not_verified");
    expect(env.state.pm[0]?.text).toContain("The model isn't available");
  });
});

describe("pickForVerification", () => {
  const LIMITED: Unavailable = { reason: "at its usage limit", until: null };
  const limited = (windowId: string) => ({
    provider: "claude",
    windowId,
    status: "limited" as const,
    resetsAt: new Date(T0_MS + 3_600_000).toISOString(),
    observedAt: new Date(T0_MS).toISOString(),
  });
  let refreshed = 0;
  const deps = (
    unavailable: Array<{ provider: string } & Unavailable>,
    o: { windows?: ReviewerPickDeps["windows"]; skippedOnly?: string[] } = {},
  ): ReviewerPickDeps => ({
    sessions: {
      providers: () =>
        ["codex", "claude"].filter((id) => !unavailable.some((u) => u.provider === id)),
      unavailable: () => unavailable,
      displayName: (id) => id,
      refreshAvailability: () => {
        refreshed += 1;
      },
      runnable: (id) =>
        ({ runnable: o.skippedOnly?.includes(id) ?? false }) as ReturnType<
          ReviewerPickDeps["sessions"]["runnable"]
        >,
    },
    tuning: FactoryTuning.parse({}),
    windows: o.windows ?? [],
    nowMs: T0_MS,
  });
  const codexOut = { provider: "codex", reason: "not signed in", until: null };
  const claudeOut = { provider: "claude", ...LIMITED };
  const author = { provider: "claude", model: "claude-sonnet-5-6" };

  it("detects providers again on every pick", () => {
    refreshed = 0;
    pickForVerification(deps([]), author, false);
    expect(refreshed).toBe(1);
  });

  it("reviews on the builder's model while only another of its models is at its limit", () => {
    const opus = deps([codexOut, claudeOut], { windows: [limited("weekly-opus")] });
    expect(pickForVerification(opus, author, false)).toMatchObject({
      wait: false,
      provider: "claude",
      model: "claude-sonnet-5-6",
    });
    for (const windows of [
      [limited("weekly-sonnet")],
      [limited("weekly")],
      [limited("weekly-opus"), limited("5h")],
    ]) {
      const own = deps([codexOut, claudeOut], { windows });
      expect(pickForVerification(own, author, false).wait).toBe(true);
    }
    // The builder's model isn't known: it may be the limited one.
    expect(pickForVerification(opus, { provider: "claude", model: null }, false).wait).toBe(true);
  });

  it("counts a provider skipped after a failure only on a retry", () => {
    const skipped = deps([codexOut, { ...claudeOut, reason: "failed to start" }], {
      skippedOnly: ["claude"],
    });
    expect(pickForVerification(skipped, author, false).wait).toBe(true);
    expect(pickForVerification(skipped, author, true)).toMatchObject({ provider: "claude" });
  });
});
