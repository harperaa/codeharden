import { execFileSync } from "node:child_process";
import type { HardenGitConfigEntry } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type GitPush, pushRule } from "../src/harden/sandboxes/push-rule";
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
const rule = (command: GitPush, config = cleanConfig, hooks: string[] = []) =>
  pushRule({
    command,
    sessionBranch: OWN,
    defaultBranches: ["trunk", null],
    expectedUrl: URL,
    inspect: { config, hooks },
  });

describe("the push rule's table", () => {
  it("lets the session's own branch through, to origin", () => {
    expect(rule(push())).toEqual({ ok: true, command: { ...push(), remote: "origin" } });
    // A push that names no branch is the session's own.
    expect(rule(push({ branch: undefined }))).toEqual({
      ok: true,
      command: { ...push(), remote: "origin", branch: OWN },
    });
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
    const pushed = await env.server.services.workbench.push(id, {});
    expect(pushed).toEqual({ remote: "origin", branch: session.branch });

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
});
