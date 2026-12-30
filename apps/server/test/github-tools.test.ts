import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;

beforeEach(() => {
  env = createGithubEnv();
});
afterEach(() => env.close());

describe("create pull request", () => {
  it("never force-pushes a branch the session doesn't own, or on other failures", async () => {
    env.pushRejection =
      "git push failed (1): ! [rejected] feature/shared -> feature/shared (fetch first)";
    // An existing folder on a branch the session didn't create.
    const shared = env.addSession({ worktreePath: null, branch: "feature/shared" });
    await expect(
      env.service.createPullRequest(shared.id, { title: "fix: bug" }),
    ).rejects.toMatchObject({ code: "git_failed" });
    env.pushRejection = "git push failed (128): fatal: could not read from remote repository";
    const own = env.addSession();
    await expect(
      env.service.createPullRequest(own.id, { title: "fix: bug" }),
    ).rejects.toMatchObject({ code: "git_failed" });
    const pushes = env.runnerCalls.filter((c) => c.name === "git.push");
    expect(pushes).toHaveLength(2);
    expect(pushes.some((c) => "forceWithLease" in c)).toBe(false);
  });
});

describe("attach evidence", () => {
  it("refuses files outside the worktree and needs a target", async () => {
    const session = env.addSession();
    await expect(env.service.attachEvidence(session.id, { summary: "x" })).rejects.toMatchObject({
      code: "no_target",
    });
    await expect(
      env.service.attachEvidence(session.id, {
        target: { kind: "issue", number: 1 },
        files: [{ path: "../../etc/hosts" }],
      }),
    ).rejects.toMatchObject({ status: expect.any(Number) });
  });
});
