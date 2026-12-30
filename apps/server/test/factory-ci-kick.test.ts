import type { FactoryItem, Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CI_KICK_NUDGE, kickCi } from "../src/services/factory/ci-kick";
import type { FactoryPr } from "../src/services/factory/github-port";
import { FACTORY_STARTER } from "../src/services/factory/starter";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";
import type { FakePr } from "./support/fake-factory-github";

/**
 * Starting CI again on a factory PR whose CI never started (`services/factory/ci-kick.ts`),
 * called directly with the factory's context: when it is owed, when it is dropped, bringing a
 * PR behind the default branch up to date, and which agent pushes the commit that starts it.
 */

let env: FactoryEnv;
beforeEach(() => {
  env = createFactoryEnv({ limits: { maxConcurrentSessions: 2 } });
});
afterEach(() => env.close());

const KICKED = (sha: string) => `ci_kicked_${sha}`;

/** A factory session, running as the launcher leaves it. */
async function factorySession(): Promise<string> {
  const res = await env.sessions.start({
    projectId: env.project.id,
    role: "agent",
    startedBy: FACTORY_STARTER,
    workKey: "issue:3",
  } as Parameters<FactoryEnv["sessions"]["start"]>[0]);
  if (res.status !== "started") throw new Error("not started");
  return res.sessionId;
}

/** A verifying item whose PR has no checks, its builder idle after a turn, the kick owed. */
async function kickOwed(opts: { kick?: boolean; pr?: Partial<FakePr> } = {}) {
  const builder = await factorySession();
  env.ranTurn(builder);
  env.repo.update(builder, (s) => ({ ...s, status: "idle" }));
  const pr = env.gh.openPr({
    sessionId: builder,
    title: "Add a counter",
    files: ["src/counter.ts", "test/counter.test.ts"],
    checks: "none",
  });
  Object.assign(pr, opts.pr ?? {});
  const created = env.factory.data.createItem({
    projectId: env.project.id,
    workKey: "issue:3",
    title: "Add a counter",
    summary: "Users want to count things",
    source: "issue",
    stage: "verifying",
    type: "feature",
    pr: pr.ref,
    builderSessionId: builder,
    builderProvider: "claude",
    nudges: opts.kick === false ? {} : { [CI_KICK_NUDGE]: new Date().toISOString() },
  });
  return { id: created.id, builder, pr };
}

const item = (id: string) => env.factory.data.item(id) as FactoryItem;
const kick = (id: string, pr: FactoryPr) => {
  const project = env.factory.ctx.projects.get(env.project.id);
  const loop = env.factory.data.loopOrNew(env.project.id, env.now());
  return kickCi(env.factory.ctx, project, loop, item(id), pr);
};
const owed = (id: string) => Boolean(item(id).nudges[CI_KICK_NUDGE]);

describe("kickCi", () => {
  it("does nothing without a kick owed or one under way", async () => {
    const { id, pr } = await kickOwed({ kick: false });
    expect(await kick(id, pr)).toBe(false);
    expect(env.messages).toEqual([]);
    expect(env.gh.updates).toEqual([]);
  });

  it("drops the kick once checks appeared, the PR conflicts, or it has no head", async () => {
    for (const change of [
      { checks: "pending" },
      { mergeable: "conflicting" },
      { headSha: null },
    ] as Partial<FakePr>[]) {
      const { id, pr } = await kickOwed({ pr: change });
      expect(await kick(id, pr)).toBe(false);
      expect(owed(id)).toBe(false);
    }
    expect(env.messages).toEqual([]);
    expect(env.gh.updates).toEqual([]);
  });

  it("brings a PR behind the default branch up to date on its head, and drops the kick", async () => {
    const { id, pr } = await kickOwed();
    const head = pr.headSha;
    env.gh.pushMain(["src/other.ts"]);
    expect(await kick(id, pr)).toBe(true);
    expect(env.gh.updates).toEqual([{ number: pr.ref.number, expectedHeadSha: head }]);
    expect(owed(id)).toBe(false);
    expect(item(id).note).toMatch(/updating the branch/);
    expect(env.messages).toEqual([]);
  });

  it("keeps the kick and notes why when the update is refused", async () => {
    const { id, pr } = await kickOwed();
    env.gh.pushMain(["src/other.ts"]);
    // The head moved since the step read the PR: GitHub refuses the update.
    expect(await kick(id, { ...pr, headSha: "stale" })).toBe(true);
    expect(env.gh.updates).toEqual([]);
    expect(owed(id)).toBe(true);
    expect(item(id).note).toMatch(/could not update the branch \(.*head sha/);
  });

  it("asks an idle builder with a free slot once, and records the kicked head", async () => {
    const { id, pr, builder } = await kickOwed();
    expect(await kick(id, pr)).toBe(true);
    expect(env.messages.map((m) => m.sessionId)).toEqual([builder]);
    expect(owed(id)).toBe(false);
    expect(item(id).nudges[KICKED(pr.headSha as string)]).toBeTruthy();
    // While it pushes (its turn runs), CI isn't timed out on this head; nothing is sent again.
    expect(await kick(id, pr)).toBe(true);
    expect(env.messages).toHaveLength(1);
    // Its turn ended without a new head: the kick isn't owed again by itself.
    env.repo.update(builder, (s) => ({ ...s, status: "idle" }));
    expect(await kick(id, pr)).toBe(false);
    expect(env.messages).toHaveLength(1);
  });

  it("waits, sending nothing, while the builder is busy", async () => {
    const { id, pr, builder } = await kickOwed();
    env.repo.update(builder, (s) => ({ ...s, status: "running" }));
    expect(await kick(id, pr)).toBe(true);
    expect(env.messages).toEqual([]);
    expect(owed(id)).toBe(true);
  });

  it("waits for a free agent slot, sending nothing", async () => {
    const { id, pr } = await kickOwed();
    await factorySession();
    await factorySession();
    expect(await kick(id, pr)).toBe(true);
    expect(env.messages).toEqual([]);
    expect(owed(id)).toBe(true);
    expect(item(id).note).toMatch(/waiting for a free agent/);
  });

  it("starts an integrator when the builder is gone, dropping the kick only once it started", async () => {
    const { id, pr } = await kickOwed();
    env.factory.data.updateItem(id, (i) => ({ ...i, builderSessionId: null }));
    // No slot: nothing starts and the kick stays owed.
    const a = await factorySession();
    const b = await factorySession();
    const before = env.starts.length;
    expect(await kick(id, pr)).toBe(true);
    expect(env.starts).toHaveLength(before);
    expect(owed(id)).toBe(true);
    // A slot frees up: the integrator starts and takes the kick over.
    env.repo.update(a, (s) => ({ ...s, status: "idle" }));
    env.repo.update(b, (s) => ({ ...s, status: "idle" }));
    expect(await kick(id, pr)).toBe(true);
    expect(env.starts).toHaveLength(before + 1);
    expect(owed(id)).toBe(false);
    expect(item(id).nudges[KICKED(pr.headSha as string)]).toBeTruthy();
  });

  it("owes the kick again when the kicked head's agent was refused by its provider", async () => {
    const { id, pr } = await kickOwed({ kick: false });
    // An integrator was asked to push on this head, but its provider refused to open it.
    const refused = await factorySession();
    const failed: Partial<Session> = {
      status: "failed",
      startError: { message: "Not signed in", kind: "auth" },
    };
    env.repo.update(refused, (s) => ({ ...s, ...failed }) as Session);
    env.factory.data.updateItem(id, (i) => ({
      ...i,
      builderSessionId: refused,
      nudges: { [KICKED(pr.headSha as string)]: new Date().toISOString() },
    }));
    const before = env.starts.length;
    expect(await kick(id, pr)).toBe(true);
    // A fresh integrator pushes it instead.
    expect(env.starts).toHaveLength(before + 1);
    expect(item(id).builderSessionId).not.toBe(refused);
    expect(owed(id)).toBe(false);
  });
});
