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

  it("is checked out in a clone with no link to the repository's object store, at exactly that commit", async () => {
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
  /**
   * The project's repository (a bare repository standing in for the one the app recorded) with
   * `main` at two commits, the second changing a guard file, and a session's clone of it whose
   * branch, made from the second, puts the guard file back as it was and changes `package.json`.
   */
  function branches() {
    const work = repo();
    writeFileSync(join(work, "guard.ts"), "export const guard = 1;\n");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "guard");
    const first = git(work, "rev-parse", "HEAD");
    writeFileSync(join(work, "guard.ts"), "export const guard = 2;\n");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "stricter guard");
    const tip = git(work, "rev-parse", "HEAD");
    const upstream = join(temp(), "upstream.git");
    git(work, "clone", "-q", "--bare", work, upstream);
    const dir = join(temp(), "session");
    git(work, "clone", "-q", upstream, dir);
    git(dir, "checkout", "-q", "-b", "feature", tip);
    writeFileSync(join(dir, "guard.ts"), "export const guard = 1;\n");
    writeFileSync(join(dir, "package.json"), "{}\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feature");
    const head = git(dir, "rev-parse", "HEAD");
    const recorded = { repository: "o/r", url: upstream, defaultBranch: "main" };
    return { dir, first, tip, head, upstream, work, recorded };
  }

  it("is read from the recorded repository, whatever the worktree's own refs say", async () => {
    const { dir, tip, head, recorded } = branches();
    // An agent moves the local base branch to its own head: the base doesn't follow.
    git(dir, "branch", "-f", "main", head);
    git(dir, "update-ref", "refs/remotes/origin/main", head);
    const facts = await gitFacts(runTool, dir, recorded);
    expect(facts).toMatchObject({ baseCommit: tip, baseFrom: "remote", baseMoved: false });
    expect(facts.changed).toEqual(["guard.ts", "package.json"]);
  });

  it("can't be told when origin was pointed elsewhere", async () => {
    const { dir, recorded } = branches();
    const elsewhere = join(temp(), "agents-own.git");
    git(dir, "init", "-q", "--bare", elsewhere);
    git(dir, "remote", "set-url", "origin", elsewhere);
    expect(await gitFacts(runTool, dir, recorded)).toMatchObject({
      originMismatch: true,
      changed: null,
      baseCommit: null,
    });
    git(dir, "remote", "rename", "origin", "upstream");
    expect((await gitFacts(runTool, dir, recorded)).originMismatch).toBe(true);
  });

  it("fetches the base commit by its id when the worktree hasn't got it", async () => {
    const { dir, work, upstream, recorded } = branches();
    writeFileSync(join(work, "newer.md"), "newer\n");
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "newer");
    git(work, "push", "-q", upstream, "HEAD:main");
    const newer = git(work, "rev-parse", "HEAD");
    const facts = await gitFacts(runTool, dir, recorded);
    expect(facts.baseCommit).toBe(newer);
    expect(facts.changed).toContain("package.json");
  });

  it("counts from both the dialog's base and the current one when the base moved on", async () => {
    const { dir, first, tip, recorded } = branches();
    // From the dialog's older base alone, the guard file the branch put back shows no change.
    const older = await gitFacts(runTool, dir, recorded, first);
    expect(older).toMatchObject({ baseRefused: false, baseCommit: first, baseMoved: true });
    expect(older.changed).toEqual(["guard.ts", "package.json"]);
    const now = await gitFacts(runTool, dir, recorded, tip);
    expect(now).toMatchObject({ baseCommit: tip, baseMoved: false });
  });

  it("refuses the head itself, or any other commit, which would hide what changed", async () => {
    const { dir, head, recorded } = branches();
    expect((await gitFacts(runTool, dir, recorded, head)).baseRefused).toBe(true);
    expect((await gitFacts(runTool, dir, recorded, "0".repeat(40))).baseRefused).toBe(true);
    expect((await gitFacts(runTool, dir, recorded, "not-a-commit")).baseRefused).toBe(true);
  });
});
