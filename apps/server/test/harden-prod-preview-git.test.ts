import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  exportCommit,
  migrationHash,
  migrationsAtCommit,
  symlinkRefusal,
} from "../src/harden/prod-preview/commit-facts";
import { gitFacts } from "../src/harden/prod-preview/git-facts";
import { runTool } from "../src/services/exec";

/**
 * Prod preview's git, against real repositories in temp folders: a commit with a symbolic link
 * is refused, the build folder's clone borrows nothing from the repository, migrations carry
 * their content's hash, and a start's base must be the base branch's commit or one before it.
 */

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "prod-preview-git-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();

function repo(): string {
  const dir = temp();
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "# app\n");
  mkdirSync(join(dir, "apps", "server", "drizzle", "0001_first"), { recursive: true });
  writeFileSync(
    join(dir, "apps", "server", "drizzle", "0001_first", "migration.sql"),
    "CREATE x;\n",
  );
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("the commit that is built", () => {
  it("is refused when it holds a symbolic link, wherever it points", async () => {
    const dir = repo();
    const outside = temp();
    symlinkSync(outside, join(dir, "dist"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "link");
    const sha = git(dir, "rev-parse", "HEAD");
    expect(await symlinkRefusal(runTool, dir, sha)).toMatch(/symbolic links \(dist\)/);
    const dest = join(temp(), "build");
    await expect(exportCommit(runTool, dir, sha, dest)).rejects.toThrow(/symbolic links/);
    expect(existsSync(join(dest, "dist"))).toBe(false);
  });

  it("is checked out in a clone with objects of its own, at exactly that commit", async () => {
    const dir = repo();
    const sha = git(dir, "rev-parse", "HEAD");
    expect(await symlinkRefusal(runTool, dir, sha)).toBeNull();
    const dest = join(temp(), "build");
    await exportCommit(runTool, dir, sha, dest);
    expect(git(dest, "rev-parse", "HEAD")).toBe(sha);
    expect(existsSync(join(dest, ".git", "objects", "info", "alternates"))).toBe(false);
    expect(lstatSync(join(dest, "README.md")).isFile()).toBe(true);
  });

  it("names each migration with the hash of its text", async () => {
    const dir = repo();
    const sha = git(dir, "rev-parse", "HEAD");
    expect(await migrationsAtCommit(runTool, dir, sha)).toEqual([
      { name: "0001_first", hash: migrationHash("CREATE x;\n") },
    ]);
    const file = join(dir, "apps", "server", "drizzle", "0001_first", "migration.sql");
    expect(migrationHash(readFileSync(file).toString())).toBe(migrationHash("CREATE x;\n"));
  });
});

describe("the base a start counts from", () => {
  /** A base branch `main` with two commits, and a session branch with one change off the first. */
  function branches() {
    const dir = repo();
    const first = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "later.md"), "later\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "later");
    const tip = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "-b", "feature", first);
    writeFileSync(join(dir, "package.json"), "{}\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feature");
    const head = git(dir, "rev-parse", "HEAD");
    return { dir, first, tip, head };
  }

  it("is the base branch's commit read now, or one before it", async () => {
    const { dir, first, tip } = branches();
    const now = await gitFacts(runTool, dir, "main", tip);
    expect(now).toMatchObject({ baseRefused: false, baseCommit: tip, changed: ["package.json"] });
    const older = await gitFacts(runTool, dir, "main", first);
    expect(older).toMatchObject({
      baseRefused: false,
      baseCommit: first,
      changed: ["package.json"],
    });
  });

  it("refuses the head itself, or any other commit, which would hide what changed", async () => {
    const { dir, head } = branches();
    expect((await gitFacts(runTool, dir, "main", head)).baseRefused).toBe(true);
    expect((await gitFacts(runTool, dir, "main", "0".repeat(40))).baseRefused).toBe(true);
    expect((await gitFacts(runTool, dir, "main", "not-a-commit")).baseRefused).toBe(true);
  });
});
