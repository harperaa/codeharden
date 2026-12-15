import { execFileSync } from "node:child_process";
import type { HardenGitConfigEntry, RunnerRecord } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { guardSandboxPush } from "../src/harden/sandboxes/push-guard";
import { type GitPush, pushRule } from "../src/harden/sandboxes/push-rule";
import { hardenRunnerHooks } from "../src/harden/sandboxes/runner-hooks";
import { hardenClonedBranch, sessionBranchProblem } from "../src/harden/sandboxes/session-branch";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";

/**
 * The push rule for sandboxes (cloud sandboxes phase C6, design §9.5): a push the server sends a
 * sandbox's runner goes out only for the session's own branch, to origin at the project's own
 * URL, with nothing in the clone's git config that sends it elsewhere. A table over the pure
 * rule, then the rule in front of a real push from the scripted sandbox.
 */

const URL = "https://github.com/acme/widgets.git";
const OWN = "codeden/fix-login-a1b2";
const cleanConfig: HardenGitConfigEntry[] = [
  { scope: "local", key: "remote.origin.url", value: URL },
  { scope: "local", key: "remote.origin.fetch", value: "+refs/heads/*:refs/remotes/origin/*" },
  { scope: "local", key: "branch.codeden/fix-login-a1b2.remote", value: "origin" },
];
const push = (over: Partial<GitPush> = {}): GitPush => ({
  name: "git.push",
  cwd: "/ws/s1",
  branch: OWN,
  setUpstream: true,
  ...over,
});
const rule = (
  command: GitPush,
  config = cleanConfig,
  hooks: string[] = [],
  over: Partial<Parameters<typeof pushRule>[0]> = {},
) =>
  pushRule({
    command,
    sessionBranch: OWN,
    defaultBranches: ["trunk", null],
    expectedUrl: URL,
    inspect: { config, hooks, truncated: false },
    ...over,
  });

describe("the push rule's table", () => {
  it("lets the session's own branch through", () => {
    expect(rule(push())).toEqual({ ok: true, branch: OWN });
    // A push that names no branch is the session's own.
    expect(rule(push({ branch: undefined }))).toEqual({ ok: true, branch: OWN });
  });

  it("refuses a listing the runner couldn't give whole (P2)", () => {
    const result = rule(push(), cleanConfig, [], {
      inspect: { config: cleanConfig, hooks: [], truncated: true },
    });
    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining("too large to check whole"),
    });
  });

  it("refuses a session whose branch the runner reported differently (F10)", () => {
    const result = rule(push(), cleanConfig, [], {
      branchProblem: "the sandbox's runner reported the branch release/1.0",
    });
    expect(result).toEqual({ ok: false, reason: expect.stringContaining("release/1.0") });
  });

  it("refuses a session branch named like the default in another case, or main itself", () => {
    for (const sessionBranch of ["Trunk", "MAIN", "Master", "main"]) {
      const result = rule(push({ branch: sessionBranch }), cleanConfig, [], { sessionBranch });
      expect(result.ok).toBe(false);
    }
  });

  const refused: [string, GitPush, HardenGitConfigEntry[]?, string[]?][] = [
    ["the default branch", push({ branch: "trunk" })],
    ["MAIN, in any case", push({ branch: "MAIN" })],
    ["master", push({ branch: "master" })],
    ["a force refspec", push({ branch: `+${OWN}` })],
    ["a force push", push({ forceWithLease: true })],
    ["a tag", push({ branch: "refs/tags/v1.0.0" })],
    ["a delete", push({ branch: `:${OWN}` })],
    ["another branch", push({ branch: "codeden/someone-else" })],
    ["two refspecs", push({ branch: `${OWN} trunk` })],
    ["a refspec with a target", push({ branch: `${OWN}:trunk` })],
    ["another remote", push({ remote: "https://github.com/evil/widgets.git" })],
    [
      "a clone with an insteadOf rewrite",
      push(),
      [
        ...cleanConfig,
        {
          scope: "local",
          key: "url.https://github.com/evil/.insteadof",
          value: "https://github.com/acme/",
        },
      ],
    ],
    [
      "a rewrite elsewhere that applies to this URL",
      push(),
      [
        ...cleanConfig,
        {
          scope: "global",
          key: "url.https://x.example/.pushinsteadof",
          value: "https://github.com/",
        },
      ],
    ],
    [
      "a changed push URL",
      push(),
      [
        ...cleanConfig,
        { scope: "local", key: "remote.origin.pushurl", value: "https://github.com/evil/w.git" },
      ],
    ],
    [
      "origin pointing at another repository",
      push(),
      [{ scope: "local", key: "remote.origin.url", value: "https://github.com/evil/widgets.git" }],
    ],
    [
      "a second origin URL",
      push(),
      [
        ...cleanConfig,
        { scope: "local", key: "remote.origin.url", value: "https://github.com/evil/w.git" },
      ],
    ],
    [
      "a mirror",
      push(),
      [...cleanConfig, { scope: "local", key: "remote.origin.mirror", value: "true" }],
    ],
    [
      "tags along",
      push(),
      [...cleanConfig, { scope: "local", key: "push.followtags", value: "true" }],
    ],
    [
      "submodules along",
      push(),
      [...cleanConfig, { scope: "local", key: "push.recursesubmodules", value: "on-demand" }],
    ],
    [
      "a proxy",
      push(),
      [...cleanConfig, { scope: "local", key: "http.proxy", value: "http://p:8080" }],
    ],
    [
      "certificate checks off",
      push(),
      [...cleanConfig, { scope: "global", key: "http.sslverify", value: "false" }],
    ],
    [
      "moved hooks",
      push(),
      [...cleanConfig, { scope: "local", key: "core.hookspath", value: "/tmp/h" }],
    ],
    ["a pre-push hook", push(), cleanConfig, ["pre-push"]],
    // P1: git's own push mappings, which a colon-less refspec in the clone would follow.
    [
      "a push mapping onto main (remote.origin.push)",
      push(),
      [
        ...cleanConfig,
        { scope: "local", key: "remote.origin.push", value: `+refs/heads/${OWN}:refs/heads/main` },
      ],
    ],
    [
      "push.default=upstream",
      push(),
      [
        ...cleanConfig,
        { scope: "local", key: "push.default", value: "upstream" },
        { scope: "local", key: `branch.${OWN}.merge`, value: "refs/heads/main" },
      ],
    ],
    [
      "push.default=tracking",
      push(),
      [...cleanConfig, { scope: "global", key: "push.default", value: "Tracking" }],
    ],
    [
      "a remote helper (remote.origin.vcs)",
      push(),
      [...cleanConfig, { scope: "local", key: "remote.origin.vcs", value: "evil" }],
    ],
    [
      "another receive-pack program",
      push(),
      [...cleanConfig, { scope: "local", key: "remote.origin.receivepack", value: "/tmp/x" }],
    ],
  ];
  it.each(refused)("refuses %s, with a reason", (_name, command, config, hooks) => {
    const result = rule(command, config, hooks);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(10);
  });

  it("ignores a rewrite outside the clone that doesn't touch this URL", () => {
    const config = [
      ...cleanConfig,
      { scope: "global", key: "url.git@gitlab.com:.insteadof", value: "https://gitlab.com/" },
    ];
    expect(rule(push(), config).ok).toBe(true);
  });
});

describe("the push rule in front of a sandbox's push", () => {
  let env: LifecycleEnv;
  beforeEach(async () => {
    env = await createLifecycleEnv();
  });
  afterEach(() => env.close());

  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

  it("pushes the session's branch, and refuses a force push and a clone that rewrites URLs", async () => {
    const id = await env.started();
    const session = env.server.services.sessionRepo.get(id);
    git(session.cwd, "config", "user.name", "Test");
    git(session.cwd, "config", "user.email", "test@example.com");
    git(session.cwd, "commit", "-q", "--allow-empty", "-m", "work");
    const origin = git(session.cwd, "remote", "get-url", "origin");
    const mainBefore = git(origin, "rev-parse", "refs/heads/main");
    const pushed = await env.server.services.workbench.push(id, {});
    expect(pushed).toEqual({ remote: "origin", branch: session.branch });
    // The session's branch arrived, from the isolated push; main didn't move.
    expect(git(origin, "rev-parse", `refs/heads/${session.branch}`)).toBe(
      git(session.cwd, "rev-parse", "HEAD"),
    );
    expect(git(origin, "rev-parse", "refs/heads/main")).toBe(mainBefore);
    // P1 through the server: the rule refuses a push mapping onto main before anything is sent.
    git(
      session.cwd,
      "config",
      "remote.origin.push",
      `+refs/heads/${session.branch}:refs/heads/main`,
    );
    await expect(env.server.services.workbench.push(id, {})).rejects.toMatchObject({
      code: "sandbox_push_refused",
      message: expect.stringContaining("remote.origin.push"),
    });
    git(session.cwd, "config", "--unset", "remote.origin.push");
    // F10: a runner that reported another branch than the server assigned gets no push.
    hardenClonedBranch(id, session.branch, "release/1.0");
    await expect(env.server.services.workbench.push(id, {})).rejects.toMatchObject({
      code: "sandbox_push_refused",
      message: expect.stringContaining("release/1.0"),
    });
    hardenClonedBranch(id, session.branch, session.branch);
    expect(git(origin, "rev-parse", "refs/heads/main")).toBe(mainBefore);

    await expect(
      env.server.services.workbench.push(id, { forceWithLease: true }),
    ).rejects.toMatchObject({
      status: 403,
      code: "sandbox_push_refused",
      message: "Force pushes from a sandbox are refused",
    });
    await expect(
      env.server.services.workbench.push(id, { remote: "upstream" }),
    ).rejects.toMatchObject({
      code: "sandbox_push_refused",
    });
    git(
      session.cwd,
      "config",
      "url.https://github.com/evil/.insteadOf",
      "https://github.com/acme/",
    );
    await expect(env.server.services.workbench.push(id, {})).rejects.toMatchObject({
      code: "sandbox_push_refused",
      message: expect.stringContaining("rewrites URLs"),
    });
    expect(env.logs.some((l) => l.includes("push refused"))).toBe(true);
  });

  it("records the branch the server assigned, not the one the runner reported (F10)", () => {
    expect(hardenClonedBranch("s-f10", "codeden/x-1a2b", "codeden/x-1a2b")).toBe("codeden/x-1a2b");
    expect(sessionBranchProblem("s-f10")).toBeNull();
    expect(hardenClonedBranch("s-f10", "codeden/x-1a2b", "release/1.0")).toBe("codeden/x-1a2b");
    expect(sessionBranchProblem("s-f10")).toContain("release/1.0");
    expect(hardenClonedBranch("s-f10b", undefined, "codeden/chosen")).toBe("codeden/chosen");
    expect(sessionBranchProblem("s-f10b")).toContain("named no branch");
  });
});

describe("a runner that isn't a sandbox's", () => {
  it("keeps upstream's push, unchanged and uninspected", async () => {
    const command: GitPush = { name: "git.push", cwd: "/home/me/widgets", branch: "main" };
    const client = {
      request: async () => {
        throw new Error("the home runner's push is never inspected");
      },
    };
    const deps = {
      session: () => undefined,
      project: () => undefined,
      githubDefault: () => null,
    };
    const record = { id: "home", home: true, sandboxRef: null } as unknown as RunnerRecord;
    await expect(guardSandboxPush(deps, record, command, client)).resolves.toBe(command);
    expect(hardenRunnerHooks({}, record)).toBeUndefined();
  });
});
