import { defaultSettings, type InboxItem, type Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HardenInboxSettler } from "../src/harden/inbox-settle";
import { verifyInboxId } from "../src/harden/verification/closed-pr";
import { cleanupInboxId } from "../src/services/sessions/worktree-cleanup";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/** Inbox items with nothing left to ask resolve by themselves, and no others. */

const NOW = "2026-12-30T10:00:00.000Z";
let env: GithubEnv;
let settler: HardenInboxSettler;
let prs: Map<number, "open" | "draft" | "merged" | "closed">;
let issues: Map<number, "open" | "closed">;

beforeEach(() => {
  env = createGithubEnv();
  prs = new Map();
  issues = new Map();
  const state = <T>(s: T | undefined) => (s === undefined ? undefined : { state: s });
  settler = new HardenInboxSettler({
    store: env.store,
    inbox: env.inbox,
    repo: env.repo,
    github: { pr: (_p, n) => state(prs.get(n)), issue: (_p, n) => state(issues.get(n)) },
    worktrees: () => defaultSettings().worktrees,
    now: () => new Date(NOW),
  });
});
afterEach(async () => {
  settler.stop();
  vi.useRealTimers();
  await env.close();
});

function put(id: string, patch: Partial<InboxItem> = {}): string {
  env.inbox.put({
    id,
    kind: "pr_review",
    status: "open",
    priority: "normal",
    notify: "needs_you",
    title: id,
    body: null,
    projectId: env.githubProject.id,
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: NOW,
    updatedAt: NOW,
    resolvedAt: null,
    resolution: null,
    ...patch,
  });
  return id;
}
const pr = (number: number) => ({
  number,
  url: `https://github.com/acme/widgets/pull/${number}`,
  state: "open" as const,
});
const issue = (number: number) => ({
  number,
  url: `https://github.com/acme/widgets/issues/${number}`,
});
const settledIds = () =>
  settler
    .sweep()
    .map((i) => i.id)
    .sort();

describe("factory digests", () => {
  it("keeps only the newest of each project", () => {
    const digest = (project: string, day: string) =>
      put(`inbox:factory-digest:${project}:${day}`, { kind: "automation_result" });
    const old = [digest("a", "2026-12-27"), digest("a", "2026-12-28")];
    const kept = [digest("a", "2026-12-29"), digest("b", "2026-12-20")];
    expect(settledIds()).toEqual(old);
    for (const id of kept) expect(env.inbox.find(id)?.status).toBe("open");
    expect(env.inbox.find(old[0] as string)?.resolution).toEqual({
      by: "codeden",
      note: "A newer digest arrived (2026-12-29)",
    });
  });
});

describe("notices about a pull request or an issue", () => {
  it("resolve once it is merged or closed, a verification's own included", () => {
    prs.set(1, "merged").set(2, "closed").set(3, "open").set(4, "draft");
    const verify = put(verifyInboxId(env.githubProject.id, 1), { pr: pr(1) });
    const closed = put("closed", { pr: pr(2) });
    put("open", { pr: pr(3) });
    put("draft", { pr: pr(4) });
    // Never synced: nothing is known, so it stays.
    put("unknown", { pr: pr(5) });
    issues.set(8, "closed").set(9, "open");
    const conflict = put("conflict:1", { kind: "conflict", issue: issue(8) });
    put("issue-open", { kind: "automation_result", issue: issue(9) });
    // Its pull request is what counts, not the issue behind it.
    put("pr-of-closed-issue", { pr: pr(3), issue: issue(8) });
    expect(settledIds()).toEqual([closed, conflict, verify].sort());
    expect(env.inbox.find(conflict)?.status).toBe("dismissed");
    expect(env.inbox.find(verify)?.status).toBe("resolved");
  });

  it("leaves everything that still asks something", () => {
    prs.set(1, "merged");
    issues.set(8, "closed");
    for (const kind of [
      "approval",
      "question",
      "run_failed",
      "message",
      "triage",
      "spec_approval",
    ] as const) {
      put(kind, { kind, pr: pr(1), issue: issue(8) });
    }
    expect(settledIds()).toEqual([]);
  });
});

describe("a worktree that couldn't be removed", () => {
  const item = (patch: Partial<Session>) => {
    const session = env.addSession(patch);
    return put(cleanupInboxId(session.id), { kind: "cleanup_failed", sessionId: session.id });
  };

  it("resolves once it is gone or its cleanup isn't due any more", () => {
    const gone = item({ archivedAt: NOW, worktreeRemovedAt: NOW });
    const inUse = item({ archivedAt: null, updatedAt: NOW });
    item({ archivedAt: NOW });
    // A kept container has the same kind of item and its own way out.
    item({ archivedAt: null, workspace: { backend: "docker" } as Session["workspace"] });
    expect(settledIds()).toEqual([gone, inUse].sort());
  });
});

describe("when it runs", () => {
  it("settles what piled up at start, and once shortly after a change", async () => {
    vi.useFakeTimers();
    prs.set(1, "merged").set(2, "open");
    const before = put("before", { pr: pr(1) });
    const later = put("later", { pr: pr(2) });
    settler.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(env.inbox.find(before)?.status).toBe("resolved");
    expect(env.inbox.find(later)?.status).toBe("open");
    prs.set(2, "merged");
    put("another", { pr: pr(3) });
    await vi.advanceTimersByTimeAsync(1000);
    expect(env.inbox.find(later)?.status).toBe("resolved");
  });
});
