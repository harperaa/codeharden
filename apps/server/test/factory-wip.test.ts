import type { FactoryItem, FactoryLoop, GitHubPrRef, Project } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { buildsAhead, unopenedBuilds, wipLimit, wipOf } from "../src/services/factory/wip";
import { createFactoryEnv, type FactoryEnv } from "./support/factory-env";

/**
 * The work-in-progress limit (`services/factory/wip.ts`) read directly against the factory's
 * store: which open PRs count, which builds take room, and when the limit holds. The loop's own
 * suites reach it end to end; these pin its cases one by one.
 */

let env: FactoryEnv;
afterEach(() => env?.close());

let issue = 0;
const prRef = (number: number, state: GitHubPrRef["state"] = "open"): GitHubPrRef => ({
  number,
  url: `https://github.com/acme/app/pull/${number}`,
  state,
  title: `PR ${number}`,
});

/** An item at `stage`, with whatever else the case needs. */
function item(stage: FactoryItem["stage"], patch: Partial<FactoryItem> = {}): FactoryItem {
  issue += 1;
  const created = env.factory.data.createItem({
    projectId: env.project.id,
    workKey: `issue:${issue}`,
    title: `Item ${issue}`,
    summary: "Something to do",
    source: "issue",
    stage,
    type: "feature",
  });
  return env.factory.data.updateItem(created.id, (i) => ({ ...i, ...patch }));
}

/** A builder on `provider` that ran a turn (so its failed work is tied to that provider). */
async function builder(provider: string): Promise<string> {
  const res = await env.sessions.start({
    projectId: env.project.id,
    startedBy: { kind: "automation" },
    provider,
    input: { text: "brief", attachments: [] },
  } as unknown as Parameters<FactoryEnv["sessions"]["start"]>[0]);
  const id = (res as { sessionId: string }).sessionId;
  env.ranTurn(id);
  return id;
}

const loop = (maxOpenPrs?: number): FactoryLoop => {
  const l = env.factory.data.loopOrNew(env.project.id, env.now());
  return { ...l, tuning: { ...l.tuning, maxOpenPrs: maxOpenPrs ?? null } } as FactoryLoop;
};
const project = (): Project => env.factory.ctx.projects.get(env.project.id);
const wip = (maxOpenPrs?: number) => wipOf(env.factory.ctx, project(), loop(maxOpenPrs));

/** A failure outside its code, which the loop puts back by itself. */
const infraFailure: Partial<FactoryItem> = {
  failureKind: "infrastructure",
  reason: "CI never started on head1",
};

describe("wipOf", () => {
  it("counts open PRs of work in progress, not closed ones or items without one", () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 3 } });
    item("verifying", { pr: prRef(1) });
    item("building", { pr: prRef(2, "draft") });
    item("verifying", { pr: prRef(3, "closed") });
    item("building");
    expect(wip(5)).toMatchObject({ openPrs: 2, limit: 5, holding: false, waitingOnProvider: 0 });
  });

  it("holds exactly at the limit; an unset maxOpenPrs falls back to the agent limit", () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 2 } });
    item("verifying", { pr: prRef(1) });
    expect(wip(2)).toMatchObject({ openPrs: 1, holding: false });
    item("verifying", { pr: prRef(2) });
    expect(wip(2)).toMatchObject({ openPrs: 2, limit: 2, holding: true });
    expect(wip(3).holding).toBe(false);
    expect(wipLimit(project(), loop())).toBe(2);
    expect(wip()).toMatchObject({ limit: 2, holding: true });
  });

  it("counts a recoverable failure's open PR, but not other failures'", () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 3 } });
    item("failed", { ...infraFailure, pr: prRef(1) });
    item("failed", { failureKind: "checks", reason: "review: request_changes", pr: prRef(2) });
    item("failed", { ...infraFailure, pr: prRef(3, "closed") });
    // Recovered as often as it may be: it waits for a person now.
    item("failed", {
      ...infraFailure,
      pr: prRef(4),
      nudges: { infra_1: "x", infra_2: "x", infra_3: "x" },
    });
    expect(wip(5)).toMatchObject({ openPrs: 1, waitingOnProvider: 0, note: null });
  });

  it("doesn't count a recoverable failure waiting on a provider that can't take work", async () => {
    env = createFactoryEnv({ limits: { maxConcurrentSessions: 3 }, providers: ["claude"] });
    const onCodex = await builder("codex");
    const onClaude = await builder("claude");
    item("failed", { ...infraFailure, pr: prRef(1), builderSessionId: onCodex });
    item("failed", { ...infraFailure, pr: prRef(2), builderSessionId: onClaude });
    const w = wip(5);
    expect(w).toMatchObject({ openPrs: 1, waitingOnProvider: 1 });
    expect(w.note).toBe("1 PR waits on codex (not available) and doesn't count");
  });
});

describe("unopenedBuilds and buildsAhead", () => {
  const approved = (decidedAt: string, sentAt: string | null = null) => ({
    specApproval: {
      state: "approved" as const,
      requestedAt: "2026-01-01T00:00:00.000Z",
      decidedAt,
      by: "user" as const,
      feedback: null,
      rounds: 0,
      sentAt,
    },
  });

  it("a build without its PR takes room; a pending spec, a repair and a rebuild with a PR don't", () => {
    env = createFactoryEnv();
    item("building");
    item("building", {
      specApproval: { ...approved("x").specApproval, state: "pending", decidedAt: null, by: null },
    });
    item("building", { source: "failed_check" });
    item("building", { pr: prRef(7) });
    item("verifying");
    expect(unopenedBuilds(env.factory.ctx, env.project.id)).toBe(1);
  });

  it("an approved, unsent spec waits only behind builds and specs approved before it", () => {
    env = createFactoryEnv();
    item("building");
    const first = item("building", approved("2026-01-01T01:00:00.000Z"));
    const second = item("building", approved("2026-01-01T02:00:00.000Z"));
    const third = item("building", approved("2026-01-01T03:00:00.000Z"));
    // Approved and already sent: on its way to a PR like any other build.
    item("building", approved("2026-01-01T04:00:00.000Z", "2026-01-01T05:00:00.000Z"));
    const ctx = env.factory.ctx;
    expect(buildsAhead(ctx, env.project.id, first)).toBe(2);
    expect(buildsAhead(ctx, env.project.id, second)).toBe(3);
    expect(buildsAhead(ctx, env.project.id, third)).toBe(4);
    expect(unopenedBuilds(ctx, env.project.id)).toBe(5);
  });
});
