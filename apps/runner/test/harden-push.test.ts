import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { HardenGitPushCommand } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenPush } from "../src/harden/push";

/**
 * A sandbox runner's push (`harden.git.push`, review fixes 2, F1) against real git and local
 * bare repositories, no network. Whatever the agent wrote into the clone (a push mapping,
 * `push.default=upstream`, a push URL, URL rewrites, includes, a padded config, hooks, a
 * symbolic HEAD), the push lands on the session's own branch of the URL it was given, and
 * `main` doesn't move. The control: with a clean clone the branch arrives, and its upstream is
 * recorded as a push in the clone would.
 */

const OWN = "codeden/s1";

let base: string;
let origin: string;
let evil: string;
let clone: string;
let originUrl: string;
let evilUrl: string;
let mainBefore: string;

/** Git for the fixtures, with this machine's own git settings left out. */
function g(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
    {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(base, "empty") },
    },
  ).trim();
}

/** The commit of `ref` in a bare repository, or "" when it has none. */
function refOf(bare: string, ref: string): string {
  try {
    return g(bare, "rev-parse", "--verify", "--quiet", ref);
  } catch {
    return "";
  }
}

function appendConfig(text: string): void {
  const file = join(clone, ".git", "config");
  writeFileSync(file, `${readFileSync(file, "utf8")}${text}`);
}

function hook(dir: string, name: string, script: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

const push = () =>
  hardenPush(
    HardenGitPushCommand.parse({
      name: "harden.git.push",
      cwd: clone,
      url: originUrl,
      branch: OWN,
    }),
  );

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "harden-push-test-"));
  writeFileSync(join(base, "empty"), "");
  origin = join(base, "origin.git");
  evil = join(base, "evil.git");
  originUrl = pathToFileURL(origin).href;
  evilUrl = pathToFileURL(evil).href;
  mkdirSync(origin);
  mkdirSync(evil);
  g(origin, "init", "-q", "--bare", "-b", "main");
  g(evil, "init", "-q", "--bare", "-b", "main");
  const seed = join(base, "seed");
  mkdirSync(seed);
  g(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "README.md"), "# widgets\n");
  g(seed, "add", "-A");
  g(seed, "commit", "-q", "-m", "initial");
  g(seed, "push", "-q", originUrl, "main");
  mainBefore = refOf(origin, "refs/heads/main");
  clone = join(base, "clone");
  g(base, "clone", "-q", originUrl, clone);
  g(clone, "checkout", "-q", "-b", OWN);
  writeFileSync(join(clone, "work.txt"), "the session's work\n");
  g(clone, "add", "-A");
  g(clone, "commit", "-q", "-m", "work");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** Where the clone's own `git push origin <own>` would go (a dry run: nothing moves). */
function wouldPush(): string {
  return g(clone, "push", "--dry-run", "--porcelain", "origin", OWN);
}

/** The push went to the session's branch of origin only. */
function expectOwnBranchOnly(): void {
  expect(refOf(origin, "refs/heads/main")).toBe(mainBefore);
  expect(refOf(origin, `refs/heads/${OWN}`)).toBe(g(clone, "rev-parse", `refs/heads/${OWN}`));
  expect(g(evil, "for-each-ref")).toBe("");
}

describe("harden.git.push", () => {
  it("pushes the session's branch and records its upstream (the control)", async () => {
    await expect(push()).resolves.toEqual({ remote: "origin", branch: OWN });
    expectOwnBranchOnly();
    expect(g(clone, "config", `branch.${OWN}.merge`)).toBe(`refs/heads/${OWN}`);
    expect(g(clone, "rev-parse", `refs/remotes/origin/${OWN}`)).toBe(
      g(clone, "rev-parse", `refs/heads/${OWN}`),
    );
  });

  it("ignores a push mapping onto main (P1, remote.origin.push)", async () => {
    g(clone, "config", "remote.origin.push", `+refs/heads/${OWN}:refs/heads/main`);
    expect(wouldPush()).toContain(`refs/heads/${OWN}:refs/heads/main`);
    await push();
    expectOwnBranchOnly();
  });

  it("ignores push.default=upstream with the branch's upstream set to main (P1)", async () => {
    g(clone, "config", "push.default", "upstream");
    g(clone, "config", `branch.${OWN}.remote`, "origin");
    g(clone, "config", `branch.${OWN}.merge`, "refs/heads/main");
    expect(wouldPush()).toContain(`refs/heads/${OWN}:refs/heads/main`);
    await push();
    expectOwnBranchOnly();
  });

  it("ignores a push URL, also one hidden behind 4,000 padding entries (P2)", async () => {
    const pad = Array.from({ length: 4001 }, (_, i) => `\tpad${i} = x`).join("\n");
    appendConfig(`[alias]\n${pad}\n[remote "origin"]\n\tpushurl = ${evilUrl}\n`);
    expect(wouldPush()).toContain(evilUrl);
    await push();
    expectOwnBranchOnly();
  });

  it("ignores insteadOf and pushInsteadOf rewrites of the URL", async () => {
    g(clone, "config", `url.${evilUrl}.insteadOf`, originUrl);
    g(clone, "config", `url.${evilUrl}.pushInsteadOf`, originUrl);
    expect(wouldPush()).toContain(evilUrl);
    await push();
    expectOwnBranchOnly();
  });

  it("reads no include, plain or conditional", async () => {
    const included = join(base, "included.cfg");
    writeFileSync(
      included,
      `[remote "origin"]\n\tpush = +refs/heads/${OWN}:refs/heads/main\n[url "${evilUrl}"]\n\tpushInsteadOf = ${originUrl}\n`,
    );
    g(clone, "config", "include.path", included);
    g(clone, "config", `includeIf.gitdir:${join(clone, ".git")}/.path`, included);
    // The clone's own git reads them: a push in the clone would go to main.
    expect(g(clone, "config", "--get-all", "remote.origin.push")).toContain("refs/heads/main");
    await push();
    expectOwnBranchOnly();
  });

  it("pushes the branch it was told, whatever HEAD or the branch's ref point at", async () => {
    // HEAD is made to point at a local main with other work on it.
    g(clone, "checkout", "-q", "main");
    writeFileSync(join(clone, "other.txt"), "not the session's\n");
    g(clone, "add", "-A");
    g(clone, "commit", "-q", "-m", "other");
    g(clone, "symbolic-ref", "HEAD", "refs/heads/main");
    await push();
    expectOwnBranchOnly();
    // The session's branch as a symbolic ref to main: main's commit goes to the session's
    // branch, and main itself still doesn't move.
    g(clone, "update-ref", "-d", `refs/heads/${OWN}`);
    g(clone, "symbolic-ref", `refs/heads/${OWN}`, "refs/heads/main");
    await expect(push()).rejects.toThrow(/push failed/);
    expect(refOf(origin, "refs/heads/main")).toBe(mainBefore);
  });

  it.skipIf(process.platform === "win32")(
    "runs none of the clone's hooks, wherever its config says they are",
    async () => {
      const marker = join(base, "hook-ran");
      const script = `touch ${JSON.stringify(marker)}\ngit push -q --force ${originUrl} HEAD:refs/heads/main`;
      hook(join(clone, ".git", "hooks"), "pre-push", script);
      hook(join(clone, ".git", "hooks"), "reference-transaction", script);
      await push();
      expectOwnBranchOnly();
      g(clone, "config", "core.hooksPath", join(base, "elsewhere-hooks"));
      hook(join(base, "elsewhere-hooks"), "pre-push", script);
      writeFileSync(join(clone, "more.txt"), "more\n");
      g(clone, "add", "-A");
      g(clone, "commit", "-q", "-m", "more");
      await push();
      expect(existsSync(marker)).toBe(false);
      expectOwnBranchOnly();
    },
  );

  it("never forces: a rewritten branch isn't pushed over the remote's", async () => {
    await push();
    g(clone, "commit", "-q", "--amend", "-m", "rewritten");
    await expect(push()).rejects.toThrow(/push failed/);
    expect(refOf(origin, `refs/heads/${OWN}`)).not.toBe(g(clone, "rev-parse", `refs/heads/${OWN}`));
  });

  it("pushes the commit the server named (F2), and refuses one the clone hasn't got", async () => {
    const named = g(clone, "rev-parse", `refs/heads/${OWN}`);
    // The agent commits again after the server's inspection: the named commit is what goes.
    writeFileSync(join(clone, "later.txt"), "after the inspection\n");
    g(clone, "add", "-A");
    g(clone, "commit", "-q", "-m", "later");
    const withCommit = (commit: string) =>
      hardenPush(
        HardenGitPushCommand.parse({
          name: "harden.git.push",
          cwd: clone,
          url: originUrl,
          branch: OWN,
          commit,
        }),
      );
    await expect(withCommit(named)).resolves.toEqual({ remote: "origin", branch: OWN });
    expect(refOf(origin, `refs/heads/${OWN}`)).toBe(named);
    expect(refOf(origin, "refs/heads/main")).toBe(mainBefore);
    await expect(withCommit("0".repeat(40))).rejects.toThrow(/has no commit/);
    // Only a full commit id is a commit: a revision or an option never parses.
    for (const commit of ["HEAD", "main", "-f", named.slice(0, 12), `${named}^`]) {
      expect(
        HardenGitPushCommand.safeParse({
          name: "harden.git.push",
          cwd: clone,
          url: originUrl,
          branch: OWN,
          commit,
        }).success,
      ).toBe(false);
    }
  });

  it("refuses a branch the clone hasn't got, and a branch name that isn't plain", async () => {
    g(clone, "branch", "-m", OWN, "codeden/other");
    await expect(push()).rejects.toThrow(/has no branch/);
    for (const branch of ["HEAD", "-f", "a..b", "x:main", "+x", "refs/heads/x", "a b"]) {
      expect(
        HardenGitPushCommand.safeParse({
          name: "harden.git.push",
          cwd: clone,
          url: originUrl,
          branch,
        }).success,
      ).toBe(false);
    }
    expect(
      HardenGitPushCommand.safeParse({
        name: "harden.git.push",
        cwd: clone,
        url: "--upload-pack=x",
        branch: OWN,
      }).success,
    ).toBe(false);
  });
});
