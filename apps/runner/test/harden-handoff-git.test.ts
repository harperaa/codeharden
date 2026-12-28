import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARDEN_HANDOFF_CHANGES_MAX } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hardenGitChanges, hardenGitWip, hardenHandoffPush } from "../src/harden/handoff-git";

/**
 * A handoff's `wip:` commit and push with no hook of the repository's (final review of the fixes,
 * minor 7, the probe: a `post-commit` hook that amends put an unticked `.env` into the pushed
 * HEAD), against real git and a local bare repository, no network. Every hook git would run for
 * the listing, the add, the commit and the push is planted, each one failing or leaving a mark:
 * none of them runs, and only the ticked file reaches the bare repository. Then the listing's
 * forms (minor 9) and its cost (minor 13): links, nested repositories, literal odd names through
 * stdin, and a listing too long to hash.
 */

const BRANCH = "codeden/s1";

let base: string;
let bare: string;
let clone: string;
let marks: string;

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

function hook(name: string, script: string): void {
  const dir = join(clone, ".git", "hooks");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

const mark = (name: string) => `touch "${join(marks, name)}"`;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "harden-handoff-git-"));
  writeFileSync(join(base, "empty"), "");
  marks = join(base, "marks");
  mkdirSync(marks);
  bare = join(base, "origin.git");
  g(base, "init", "-q", "--bare", bare);
  clone = join(base, "clone");
  g(base, "clone", "-q", bare, clone);
  // The runner's own git reads the clone's configuration: its identity is set there.
  g(clone, "config", "user.name", "Test");
  g(clone, "config", "user.email", "test@example.com");
  writeFileSync(join(clone, "app.txt"), "v1\n");
  g(clone, "add", "-A");
  g(clone, "commit", "-q", "-m", "base");
  g(clone, "push", "-q", "origin", "HEAD:refs/heads/main");
  g(clone, "checkout", "-q", "-b", BRANCH);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const committed = (rev = "HEAD") =>
  g(clone, "show", "--name-only", "--format=", rev).split("\n").filter(Boolean).sort();

describe("no hook of the repository's runs for a handoff (minor 7)", () => {
  it("the probe: a post-commit hook that amends adds nothing, and only the ticked file is pushed", async () => {
    writeFileSync(join(clone, "app.txt"), "v2\n");
    writeFileSync(join(clone, ".env"), "API_KEY=fake-not-a-real-key\n");
    // Each would block the commit, leave a mark, or amend the unticked `.env` into it.
    hook("pre-commit", `${mark("pre-commit")}\nexit 1`);
    hook("commit-msg", `${mark("commit-msg")}\nexit 1`);
    hook("prepare-commit-msg", `${mark("prepare-commit-msg")}\necho injected >> "$1"`);
    hook(
      "post-commit",
      `${mark("post-commit")}\ngit add .env && git commit -q --amend --no-edit --no-verify`,
    );
    hook("post-index-change", mark("post-index-change"));
    hook("reference-transaction", mark("reference-transaction"));
    hook("pre-push", `${mark("pre-push")}\nexit 1`);

    const listed = await hardenGitChanges({ name: "harden.git.changes", cwd: clone });
    expect(listed.files.map((f) => f.path).sort()).toEqual([".env", "app.txt"]);
    const done = await hardenGitWip({
      name: "harden.git.wip",
      cwd: clone,
      message: "wip: uncommitted work, handed over to Docker",
      paths: ["app.txt"],
      fingerprint: listed.fingerprint,
    });
    expect(done.commit).toBe(g(clone, "rev-parse", "HEAD"));
    expect(committed()).toEqual(["app.txt"]);
    expect(g(clone, "log", "-1", "--format=%B")).toBe(
      "wip: uncommitted work, handed over to Docker",
    );

    await hardenHandoffPush({ name: "harden.git.handoffPush", cwd: clone, branch: BRANCH });
    const pushed = g(bare, "ls-tree", "-r", "--name-only", `refs/heads/${BRANCH}`).split("\n");
    expect(pushed).toEqual(["app.txt"]);
    expect(g(bare, "rev-parse", `refs/heads/${BRANCH}`)).toBe(done.commit);
    // Its upstream is recorded, as `-u` does.
    expect(g(clone, "rev-parse", "--abbrev-ref", `${BRANCH}@{upstream}`)).toBe(`origin/${BRANCH}`);
    for (const name of [
      "pre-commit",
      "commit-msg",
      "prepare-commit-msg",
      "post-commit",
      "post-index-change",
      "reference-transaction",
      "pre-push",
    ]) {
      expect(existsSync(join(marks, name)), name).toBe(false);
    }
    // The `.env` stays behind, untracked.
    expect(g(clone, "status", "--porcelain", "--untracked-files=all")).toContain("?? .env");
  });

  it("the control: the same hooks do run for git outside the handoff", () => {
    hook("pre-commit", mark("pre-commit"));
    writeFileSync(join(clone, "app.txt"), "v2\n");
    g(clone, "commit", "-q", "-am", "by hand");
    expect(existsSync(join(marks, "pre-commit"))).toBe(true);
  });

  it("the push for this computer takes plain branch names only, never forced", async () => {
    await expect(
      hardenHandoffPush({ name: "harden.git.handoffPush", cwd: clone, branch: "-f" }),
    ).rejects.toMatchObject({ code: "bad_branch" });
    await expect(
      hardenHandoffPush({ name: "harden.git.handoffPush", cwd: clone, branch: "a..b" }),
    ).rejects.toMatchObject({ code: "bad_branch" });
    // The remote moved on: a push that isn't a fast-forward is refused, not forced.
    await hardenHandoffPush({ name: "harden.git.handoffPush", cwd: clone, branch: BRANCH });
    const other = join(base, "other");
    g(base, "clone", "-q", "-b", BRANCH, bare, other);
    writeFileSync(join(other, "theirs.txt"), "theirs\n");
    g(other, "add", "-A");
    g(other, "commit", "-q", "-m", "theirs");
    g(other, "push", "-q", "origin", BRANCH);
    const theirs = g(bare, "rev-parse", `refs/heads/${BRANCH}`);
    writeFileSync(join(clone, "mine.txt"), "mine\n");
    g(clone, "add", "-A");
    g(clone, "commit", "-q", "-m", "mine");
    await expect(
      hardenHandoffPush({ name: "harden.git.handoffPush", cwd: clone, branch: BRANCH }),
    ).rejects.toMatchObject({ code: "git_failed" });
    expect(g(bare, "rev-parse", `refs/heads/${BRANCH}`)).toBe(theirs);
  });
});

describe("what the listing says about each path (minor 9) and what it costs (minor 13)", () => {
  it("marks a link, a nested repository and literal odd names, committed as listed", async () => {
    symlinkSync("app.txt", join(clone, "link.txt"));
    const nested = join(clone, "vendor-repo");
    g(clone, "init", "-q", nested);
    writeFileSync(join(nested, "inside.txt"), "x\n");
    g(nested, "add", "-A");
    g(nested, "commit", "-q", "-m", "inside");
    for (const odd of ["-rf", ":(glob)*", "a\nb", "x*"]) {
      writeFileSync(join(clone, odd), "odd\n");
    }
    writeFileSync(join(clone, "xy.txt"), "not ticked\n");
    const listed = await hardenGitChanges({ name: "harden.git.changes", cwd: clone });
    const form = Object.fromEntries(listed.files.map((f) => [f.path, f.form]));
    expect(form).toEqual({
      "-rf": "file",
      ":(glob)*": "file",
      "a\nb": "file",
      "link.txt": "symlink",
      "vendor-repo/": "repository",
      "x*": "file",
      "xy.txt": "file",
    });
    await hardenGitWip({
      name: "harden.git.wip",
      cwd: clone,
      message: "wip: odd names",
      paths: ["-rf", ":(glob)*", "a\nb", "x*", "link.txt"],
      fingerprint: listed.fingerprint,
    });
    expect(
      g(clone, "show", "--name-only", "-z", "--format=", "HEAD").split("\0").filter(Boolean).sort(),
    ).toEqual(["-rf", ":(glob)*", "a\nb", "link.txt", "x*"].sort());
    // The link is committed as a link.
    expect(g(clone, "ls-tree", "HEAD", "link.txt")).toMatch(/^120000 /);
    const status = g(clone, "status", "--porcelain", "--untracked-files=all");
    expect(status).toContain("?? xy.txt");
    expect(status).toContain("?? vendor-repo/");
  });

  it("marks a submodule, which is committed as its commit id only", async () => {
    const lib = join(base, "lib");
    g(base, "init", "-q", lib);
    writeFileSync(join(lib, "lib.txt"), "lib\n");
    g(lib, "add", "-A");
    g(lib, "commit", "-q", "-m", "lib");
    g(clone, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib");
    const listed = await hardenGitChanges({ name: "harden.git.changes", cwd: clone });
    expect(Object.fromEntries(listed.files.map((f) => [f.path, f.form]))).toEqual({
      ".gitmodules": "file",
      lib: "submodule",
    });
  });

  it("a listing over the limit is refused without reading every file", async () => {
    const many = join(clone, "many");
    mkdirSync(many);
    for (let i = 0; i <= HARDEN_HANDOFF_CHANGES_MAX; i++) {
      writeFileSync(join(many, `f${i}.txt`), `${i}\n`);
    }
    const listed = await hardenGitChanges({ name: "harden.git.changes", cwd: clone });
    expect(listed.truncated).toBe(true);
    expect(listed.files).toHaveLength(HARDEN_HANDOFF_CHANGES_MAX);
    await expect(
      hardenGitWip({
        name: "harden.git.wip",
        cwd: clone,
        message: "wip: too many",
        paths: ["many/f1.txt"],
        fingerprint: listed.fingerprint,
      }),
    ).rejects.toMatchObject({ code: "changes_too_many" });
  });

  it("a file that changed after the listing is refused (the fingerprint, hashed by stream)", async () => {
    writeFileSync(join(clone, "app.txt"), "v2\n");
    const listed = await hardenGitChanges({ name: "harden.git.changes", cwd: clone });
    writeFileSync(join(clone, "app.txt"), "v3\n");
    await expect(
      hardenGitWip({
        name: "harden.git.wip",
        cwd: clone,
        message: "wip: late",
        paths: ["app.txt"],
        fingerprint: listed.fingerprint,
      }),
    ).rejects.toMatchObject({ code: "changes_changed" });
  });
});
