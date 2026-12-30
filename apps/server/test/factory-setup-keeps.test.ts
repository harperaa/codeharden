import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { git, SetupEnv, VISION } from "./support/setup-env";

/**
 * Setting a project up never costs it anything: git deletes what it finds no use for when it cleans
 * a repository up, by itself after a commit too, and what an old project holds outside its current
 * branch is only safe while nothing here ever starts that where it could.
 */

const REPOSITORY = "create_github_repository";
const KEY = `ghp_${"a1B2".repeat(9)}`;
/** Someone whose git cleans up all the time, and keeps nothing it finds no use for. */
const EAGER = `
[gc]
	auto = 1
	autoDetach = false
	pruneExpire = now
	reflogExpire = now
	reflogExpireUnreachable = now
[maintenance]
	auto = true
	autoDetach = false
[fetch]
	prune = true
	pruneTags = true
[init]
	defaultObjectFormat = sha256
	defaultRefFormat = reftable
`;

let env: SetupEnv;
beforeEach(async () => {
  env = await SetupEnv.start();
});
afterEach(() => env.close());

/** A project someone worked in for long: much of it is only in a tag, a stash or a log. */
function workedIn(path: string, side: string): void {
  const save = (file: string, text: string) => {
    writeFileSync(join(path, file), text);
    git(path, "add", file);
  };
  git(path, "add", "--all");
  git(path, "commit", "-qm", "one");
  git(path, "checkout", "-qb", "old");
  save("old.txt", "on a branch\n");
  git(path, "commit", "-qm", "old");
  save("tag.txt", "in a tag\n");
  git(path, "commit", "-qm", "only the tag has this");
  git(path, "tag", "lonely");
  git(path, "reset", "-q", "--hard", "HEAD~1");
  git(path, "checkout", "-q", "main");
  save("log.txt", "in the log\n");
  git(path, "commit", "-qm", "only the log has this");
  git(path, "reset", "-q", "--hard", "HEAD~1");
  save("README.md", "in a stash\n");
  git(path, "stash", "push", "-q");
  git(path, "worktree", "add", "-q", "-b", "side", side);
  writeFileSync(join(side, "staged.txt"), "staged in the worktree\n");
  git(side, "add", "staged.txt");
  // Files nobody refers to, and enough in one folder for git to want to clean up.
  for (let n = 0, found = 0; found < 4; n++) {
    const text = `nobody has this ${n}\n`;
    const id = createHash("sha1").update(`blob ${text.length}\0${text}`).digest("hex");
    if (!id.startsWith("17")) continue;
    found++;
    writeFileSync(join(env.home, "loose.txt"), text);
    git(path, "hash-object", "-w", join(env.home, "loose.txt"));
  }
  const old = new Date(Date.now() - 200 * 86_400_000);
  for (const file of readdirSync(join(path, ".git"), { recursive: true, withFileTypes: true })) {
    if (file.isFile()) utimesSync(join(file.parentPath, file.name), old, old);
  }
}

/** All of it: every object, branch, tag, stash and line of a log, and the worktree's own work. */
function holds(path: string, side: string): Set<string> {
  const logs = join(path, ".git", "logs");
  const lines = readdirSync(logs, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .flatMap((file) => {
      const at = join(file.parentPath, file.name);
      const text = readFileSync(at, "utf8").trim();
      return text.split("\n").map((line) => `${at} ${line}`);
    });
  const all = ["cat-file", "--batch-all-objects", "--batch-check"];
  return new Set([
    ...git(path, ...all).split("\n"),
    ...git(path, "for-each-ref").split("\n"),
    ...lines,
    `staged in the worktree: ${git(side, "diff", "--cached")}`,
    `damaged: ${git(path, "fsck", "--full", "--no-dangling")}`,
  ]);
}

describe("an old project", () => {
  it("loses nothing to a commit, a push, a refusal or a server that is cut off", async () => {
    const { projectId, path } = await env.app();
    const side = join(env.home, "side");
    workedIn(path, side);
    const main = git(path, "for-each-ref", "refs/heads/main");
    const before = holds(path, side);
    before.delete(main);
    const lost = () => {
      const now = holds(path, side);
      return [...before].filter((one) => !now.has(one));
    };
    // The person's own hook even cleans up in the repository the push starts in.
    const hooks = join(env.home, "hooks");
    mkdirSync(hooks);
    const mark = join(hooks, "ran").replaceAll("\\", "/");
    const clean = `#!/bin/sh\ngit gc --quiet --prune=now && echo x > '${mark}'\n`;
    writeFileSync(join(hooks, "pre-push"), clean);
    chmodSync(join(hooks, "pre-push"), 0o755);
    const shared = `[core]\n\thooksPath = ${hooks.replaceAll("\\", "/")}\n`;
    appendFileSync(join(env.home, "gitconfig"), `${EAGER}${shared}`);

    /** The server ends right before this git command. */
    const cutOffAt = async (part: string, name: string) => {
      const reached = new Promise<void>((resolve) => {
        env.intercept = (_, args) => {
          if (!args.includes(part)) return undefined;
          resolve();
          return new Promise(() => {});
        };
      });
      void env.call(name, { projectId });
      await reached;
      env.intercept = undefined;
      expect(lost()).toEqual([]);
      await env.restart();
    };

    await env.done("write_vision", { projectId, contents: `${VISION}\n${KEY}\n` });
    await env.refused("commit_project", { projectId });
    expect(lost()).toEqual([]);
    writeFileSync(join(path, ".codeden", "VISION.md"), VISION);
    await cutOffAt("commit", "commit_project");
    await env.done("commit_project", { projectId });
    expect(lost()).toEqual([]);

    const question = await env.askLater(REPOSITORY, { projectId });
    await env.answer(question, ["Create private octo/to-do"]);
    await env.done(REPOSITORY, { projectId });
    expect(lost()).toEqual([]);
    expect(readdirSync(hooks)).toContain("ran");
    const head = git(path, "rev-parse", "HEAD");
    expect(git(env.bare("octo/to-do"), "rev-parse", "main")).toBe(head);
  });

  it("keeps what is staged: a commit that can't take it as it is says so", async () => {
    const { projectId, path } = await env.app();
    writeFileSync(join(path, "run.sh"), "#!/bin/sh\n");
    writeFileSync(join(path, "gone.txt"), "only staged\n");
    git(path, "add", "run.sh", "gone.txt");
    // On disk for Linux and macOS; Windows keeps it only in the index.
    chmodSync(join(path, "run.sh"), 0o755);
    git(path, "update-index", "--chmod=+x", "run.sh");
    git(path, "update-index", "--split-index");
    renameSync(join(path, "gone.txt"), join(env.home, "gone.txt"));
    const staged = git(path, "ls-files", "--stage");
    expect(await env.refused("commit_project", { projectId })).toContain("gone.txt");
    expect(git(path, "ls-files", "--stage")).toBe(staged);
    renameSync(join(env.home, "gone.txt"), join(path, "gone.txt"));
    // A hook that says no leaves it as it was too.
    const hook = join(path, ".git", "hooks", "pre-commit");
    mkdirSync(join(path, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\necho not today >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    expect(await env.refused("commit_project", { projectId })).toContain("not today");
    expect(git(path, "ls-files", "--stage")).toBe(staged);
    writeFileSync(hook, "#!/bin/sh\nexit 0\n");
    await env.done("commit_project", { projectId });
    expect(git(path, "ls-tree", "HEAD", "run.sh")).toMatch(/^100755 /);
    expect(git(path, "status", "--porcelain")).toBe("");
  });
});
