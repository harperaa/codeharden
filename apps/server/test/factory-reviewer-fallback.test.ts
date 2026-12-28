import { randomUUID } from "node:crypto";
import { type AgentEvent, agentEventToNewEvent, type ErrorInfo } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import { factorySteps } from "./support/factory-steps";

/**
 * Where a review runs when its agent can't (§10.1, Review): on the builder's, not on whatever
 * else is installed, and it never keeps trying an agent that fails for a reason of its own.
 */

let env: FactoryEnv;
afterEach(() => env?.close());
const { item, tick, enable, backlogItem, openPr } = factorySteps(() => env);

const LIMIT: ErrorInfo = {
  code: "usageLimitExceeded",
  message: "You’ve hit your usage limit.",
  retryable: true,
  kind: "usage_limit",
};
const EMPTY: ErrorInfo = {
  code: "opencode_odd",
  message: "Your balance is\n empty. Add balance.",
  retryable: false,
  kind: "fatal",
};

/** The session's only turn fails like this. */
async function fails(sessionId: string, error: ErrorInfo): Promise<void> {
  const threadId = `t-${sessionId}`;
  const turnId = `u-${randomUUID()}`;
  const events = [
    { type: "thread.started", thread: { id: threadId } },
    { type: "turn.started", threadId, turnId },
    { type: "turn.failed", threadId, turnId, error },
  ] as AgentEvent[];
  env.store.append(events.map((e) => agentEventToNewEvent(sessionId, e)));
  await env.setStatus(sessionId, "failed");
}

/** A built pull request in review: its id, and who reviews it now. */
async function inReview(tuning: object = {}) {
  env = createFactoryEnv({ providers: ["claude", "codex", "opencode"] });
  await enable("software_factory", { autoMerge: true, tuning });
  const { id } = backlogItem();
  await tick();
  await openPr(id, "success");
  await tick();
  return { id, reviewer: () => env.repo.get(item(id).reviewerSessionId as string) };
}

describe("a reviewer that can't work", () => {
  it("is replaced by the builder's agent at its usage limit, not by any other one", async () => {
    const { id, reviewer } = await inReview({ reviewerProvider: "codex" });
    expect(item(id).builderProvider).toBe("claude");
    const first = reviewer();
    expect(first.provider).toBe("codex");
    await fails(first.id, LIMIT);
    await tick();
    await tick();
    expect(reviewer().id).not.toBe(first.id);
    expect(reviewer().provider).toBe("claude");
    expect(item(id).reviewerNote).toMatch(/codex is at its usage limit/);
  });

  it("isn't tried again and again when it fails for another reason, and the reason is told", async () => {
    const { id, reviewer } = await inReview({ reviewerProvider: "opencode" });
    const on: string[] = [];
    for (let n = 0; n < 4; n++) {
      on.push(reviewer().provider);
      await fails(reviewer().id, EMPTY);
      await tick();
      if (n < 3) await tick();
    }
    expect(on).toEqual(["opencode", "opencode", "claude", "claude"]);
    expect(item(id).reason).toBe(
      "The reviewer session failed 4 times, last on claude: Your balance is empty. Add balance",
    );
    // Nothing puts it back by itself: more tries would fail the same way.
    const before = env.starts.length;
    for (let n = 0; n < 4; n++) await tick();
    expect(item(id).stage).toBe("failed");
    expect(env.starts).toHaveLength(before);
    // A person's Retry forgets all that: the chosen reviewer first, then the builder's again.
    env.factory.retry(env.project.id, id);
    const again: string[] = [];
    for (let n = 0; n < 3; n++) {
      await tick();
      again.push(reviewer().provider);
      if (n < 2) await fails(reviewer().id, EMPTY);
      if (n < 2) await tick();
    }
    expect(again).toEqual(["opencode", "opencode", "claude"]);
  });

  it("waits when the builder's agent is out too, instead of taking one nobody chose", async () => {
    const { id, reviewer } = await inReview({ reviewerProvider: "codex" });
    await fails(reviewer().id, LIMIT);
    const observedAt = env.now().toISOString();
    const resetsAt = new Date(env.now().getTime() + 3_600_000).toISOString();
    env.rateLimits = [{ provider: "claude", status: "limited", resetsAt, observedAt }];
    await tick();
    await tick();
    expect(item(id).stage).toBe("verifying");
    expect(env.starts.map((s) => s.provider)).not.toContain("opencode");
    expect(item(id).note).toMatch(/^Waiting: codex is at its usage limit.* and claude is at its/);
    // Meanwhile it holds up nothing else: new work, or a stop once the work is done.
    const status = await env.factory.status(env.project.id);
    expect(status.wip).toMatchObject({ openPrs: 0, waitingOnProvider: 1 });
    // The limit is over: the review goes on.
    env.rateLimits = [];
    await tick();
    expect(reviewer().provider).toBe("claude");
    const after = await env.factory.status(env.project.id);
    expect(after.wip).toMatchObject({ openPrs: 1, waitingOnProvider: 0 });
  });

  it("isn't started for hours when its start fails and no other agent may review", async () => {
    // CodeHarden: on Automatic another provider may, so the builder's own is chosen by name.
    const { id, reviewer } = await inReview({ reviewerProvider: "claude" });
    const startError: ErrorInfo = { ...EMPTY, code: "worktree", message: "disk full" };
    let tries = 0;
    for (; item(id).stage === "verifying" && tries < 10; tries++) {
      env.repo.update(reviewer().id, (s) => ({ ...s, startError }));
      await env.setStatus(reviewer().id, "failed");
      await tick();
      await tick();
    }
    expect(tries).toBe(4);
    expect(item(id).stage).toBe("failed");
    expect(item(id).reason).toContain("last on claude: disk full");
  });

  it("is the one from Settings where the project leaves it on Automatic", async () => {
    env = createFactoryEnv({ providers: ["claude", "codex", "opencode"] });
    // Reviews on the provider's own model, whatever the coding agents run on there.
    const reviewer = { provider: "opencode", model: null, effort: null };
    const agent = { provider: "opencode", model: "small", effort: null };
    env.settings.update({ factory: { reviewer }, providers: { agent } });
    await enable("software_factory", { autoMerge: true });
    const { id } = backlogItem();
    await tick();
    await openPr(id, "success");
    await tick();
    expect(env.starts.at(-1)).toMatchObject({ provider: "opencode", providerDefaults: true });
    expect(env.starts.at(-1)?.model).toBeUndefined();
    expect(item(id).reviewerSessionId).not.toBeNull();
  });
});
