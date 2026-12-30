import { githubPrId, type Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GithubRateLimitError } from "../src/services/github/client";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
const P = "p-gh";

beforeEach(() => {
  env = createGithubEnv();
});
afterEach(() => env.close());

const types = (from = 0) => env.events.slice(from).map((e) => e.type);
const waitTick = () => new Promise((r) => setTimeout(r, 20));

/** Run `act` once, while the next GitHub request to a path ending in `suffix` is in flight. */
function during(suffix: string, act: () => void): void {
  const requests = env.gh.requests;
  const push = requests.push.bind(requests);
  requests.push = (...added) => {
    if (added.some((r) => r.path.endsWith(suffix))) {
      requests.push = push;
      act();
    }
    return push(...added);
  };
}

function updateProject(patch: Partial<Project>): void {
  const project = { ...env.githubProject, ...patch } as Project;
  env.store.append([{ type: "project.updated", sessionId: null, payload: { project } }]);
}

describe("github auth", () => {
  it("reads the token from gh, reports the login and never exposes the token", async () => {
    const connection = await env.service.connection();
    expect(connection).toEqual({ connected: true, source: "gh", login: "octo", message: null });
    expect(JSON.stringify(connection)).not.toContain("tok-1");
  });

  it("asks gh again after a 401 and retries with the new token", async () => {
    env.ghTokens = ["tok-old", "tok-1"];
    env.gh.addIssue({ title: "Bug" });
    const issue = await env.service.getIssue(P, 1);
    expect(issue.title).toBe("Bug");
    expect(env.gh.requests.filter((r) => r.status === 401)).toHaveLength(1);
  });
});

describe("github sync", () => {
  it("imports silently first, then uses ETags (304) and emits events for changes", async () => {
    const bug = env.gh.addIssue({ title: "Bug", labels: ["bug"] });
    env.gh.addPr("codeden/task-1", { body: "Fixes #1" });
    const session = env.addSession({ branch: "codeden/task-1" });

    await env.service.syncNow(P);
    expect(types()).toContain("github.synced");
    expect(types()).not.toContain("issue.opened");
    const prs = env.service.listPrs(P);
    expect(prs).toHaveLength(1);
    expect(prs[0]).toMatchObject({
      number: 2,
      sessionId: session.id,
      linkedIssues: [1],
      checks: { state: "none" },
    });
    expect((await env.service.listIssues(P))[0]).toMatchObject({ number: 1, labels: ["bug"] });

    // Nothing changed: the listing answers 304.
    const before = env.events.length;
    await env.service.syncNow(P);
    await env.service.syncNow(P);
    const listings = env.gh.requests.filter(
      (r) => r.path.endsWith("/issues") && r.method === "GET",
    );
    expect(listings.at(-1)?.status).toBe(304);
    expect(env.events.length).toBe(before);

    // A new issue, a label, and a check run on the session's PR.
    env.gh.addIssue({ title: "New" });
    env.gh.touch(bug.number, (i) => i.labels.push("ready"));
    env.gh.touch(2, (i) => {
      if (i.pr) i.pr.checks = [{ name: "ci", status: "IN_PROGRESS", conclusion: null }];
    });
    const mark = env.events.length;
    await env.service.syncNow(P);
    expect(types(mark)).toEqual(
      expect.arrayContaining(["issue.opened", "issue.labeled", "pr.updated"]),
    );
    const labeled = env.events.find((e) => e.type === "issue.labeled");
    expect(labeled?.payload).toMatchObject({ added: ["ready"] });

    // Checks finish green while the commit is unchanged (no updated_at bump): PR polled anyway.
    const pr = env.gh.issues.get(2);
    if (pr?.pr) pr.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }];
    const mark2 = env.events.length;
    await env.service.syncNow(P);
    expect(types(mark2)).toEqual(["pr.checks_passed"]);
    expect(env.events.at(-1)?.sessionId).toBe(session.id);
  });

  it("emits review.submitted and pr.checks_failed", async () => {
    env.gh.addPr("feature/x");
    await env.service.syncNow(P);
    env.gh.touch(1, (i) => {
      if (!i.pr) return;
      i.pr.headSha = "sha-2";
      i.pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }];
      i.pr.reviews = [
        {
          id: "r1",
          author: "lee",
          state: "CHANGES_REQUESTED",
          body: "Fix it",
          submittedAt: "2026-11-01T01:00:00Z",
        },
      ];
    });
    const mark = env.events.length;
    await env.service.syncNow(P);
    expect(types(mark)).toEqual(["review.submitted", "pr.checks_failed", "pr.updated"]);
    const pr = env.service.listPrs(P)[0];
    expect(pr).toMatchObject({
      reviewDecision: "changes_requested",
      checks: { state: "failure", failed: 1 },
    });
  });

  it("marks the session done and links back to the issue when its PR merges", async () => {
    env.gh.addIssue({ title: "Bug" });
    const session = env.addSession({
      branch: "codeden/fix",
      issue: { number: 1, url: "https://github.com/acme/widgets/issues/1" },
    });
    env.gh.addPr("codeden/fix", { body: "Fixes #1" });
    await env.service.syncNow(P);
    env.service.start({ sync: false });

    const merged = await env.service.mergePr(`${P}:2`, { method: "squash" });
    expect(merged).toEqual({ merged: true, sha: "merge-sha" });
    const mergeCall = env.gh.requests.find((r) => r.path.endsWith("/pulls/2/merge"));
    expect(mergeCall?.body).toMatchObject({ merge_method: "squash" });
    expect(types()).toContain("pr.merged");

    for (let i = 0; i < 50 && env.repo.get(session.id).status !== "completed"; i++)
      await waitTick();
    await waitTick();
    const after = env.repo.get(session.id);
    expect(after.status).toBe("completed");
    expect(after.pr).toMatchObject({ number: 2, state: "merged" });
    expect(env.runnerCalls.some((c) => c.name === "session.stop")).toBe(true);
    expect(env.gh.issues.get(1)?.comments.at(-1)?.body).toContain("Resolved by #2");
  });

  it("picks up an issue the listing returns late, exactly once", async () => {
    env.gh.addIssue({ title: "A" });
    env.gh.addIssue({ title: "B" });
    await env.service.syncNow(P);
    // A changes before B, but GitHub's listing returns only B on the first poll.
    env.gh.touch(1, (i) => i.labels.push("ready"));
    env.gh.touch(2, (i) => {
      i.title = "B2";
    });
    env.gh.unlisted.add(1);
    const mark = env.events.length;
    await env.service.syncNow(P);
    expect(types(mark)).toEqual(["issue.updated"]);

    env.gh.unlisted.delete(1);
    await env.service.syncNow(P);
    // Returned again, unchanged, beside a new change to B: no duplicate for A.
    env.gh.touch(2, (i) => {
      i.title = "B3";
    });
    await env.service.syncNow(P);
    const forA = env.events
      .slice(mark)
      .filter((e) => (e.payload as { issue?: { number: number } }).issue?.number === 1);
    expect(forA.map((e) => e.type)).toEqual(["issue.labeled"]);
    expect(types(mark).filter((t) => t === "issue.updated")).toHaveLength(2);
  });

  it("saves nothing from a poll dropped by a repository change, so the PRs are re-imported", async () => {
    env.gh.addPr("feature");
    await env.service.syncNow(P);
    expect(env.service.data.prs(P, "all")).toHaveLength(1);

    const { github } = env.githubProject as Extract<Project, { kind: "github" }>;
    during("/issues", () => updateProject({ github: { ...github, repo: "gadgets" } }));
    await env.service.syncNow(P);
    expect(env.service.data.prs(P, "all")).toHaveLength(0);
    expect(env.service.data.syncState(P).baselineAt).toBeNull();

    // Back on the first repository, the next poll is a baseline again: the PR comes back
    // without having changed.
    updateProject({ github });
    await env.service.syncNow(P);
    expect(env.service.data.prs(P, "all")).toHaveLength(1);
  });

  it("backs off on rate limits", async () => {
    env.gh.rateLimited = true;
    await expect(env.service.syncNow(P)).rejects.toBeInstanceOf(GithubRateLimitError);
    const status = env.service.sync.status(P);
    expect(status.lastError).toContain("rate limit");
    expect(Date.parse(status.nextSyncAt ?? "") - Date.now()).toBeGreaterThan(60_000);
  });
});

it("batches factory checks but reads a new head and its live checks again before merge", async () => {
  const numbers = Array.from({ length: 100 }, (_, n) => env.gh.addPr(`feature-${n}`).number);
  const reads = await env.service.factoryPrReads(P, numbers);
  expect(reads.size).toBe(100);
  const count = (suffix: string) => env.gh.requests.filter((r) => r.path.endsWith(suffix)).length;
  expect(count("/graphql")).toBe(5);
  expect(count("/files")).toBe(0);
  const before = await reads.get(1)?.();
  expect(before?.checks.state).toBe("none");
  const current = () => env.service.getPrDetails(githubPrId(P, 1), { factory: true });
  await current();
  expect(count("/files")).toBe(1);
  env.gh.touch(1, (issue) => {
    if (!issue.pr) return;
    issue.pr.headSha = "next";
    issue.pr.checks = [{ name: "build", status: "IN_PROGRESS", conclusion: null }];
  });
  expect(await current()).toMatchObject({ headSha: "next", checks: { state: "pending" } });
  expect(count("/files")).toBe(2);
  expect(count("/graphql")).toBe(7);
});
