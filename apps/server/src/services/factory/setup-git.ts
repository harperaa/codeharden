import { devNull } from "node:os";
import { resolve } from "node:path";
import { conflict, ServiceError } from "../errors";
import type { Exec, ExecOptions, ExecResult } from "../exec";
import { detectPlainFolder, redactUrls, sameRealPath } from "../projects/detect";

/**
 * Git in a project's own folder while it is set up as a factory (`setup-guide.ts`). A folder that
 * isn't the root of its own repository is refused (`ownRepository`): git would quietly work on the
 * repository around it, and commit or publish files the project doesn't hold.
 */

/** Enough for the paths of a very large history; a longer list is refused, never cut short. */
export const LIST_MAX = 64 * 1024 * 1024;

/** Git means that folder, whatever CodeDen was started from. */
const THAT_FOLDER: NodeJS.ProcessEnv = {
  GIT_DIR: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_NAMESPACE: undefined,
  GIT_ATTR_SOURCE: undefined,
  GIT_EXTERNAL_DIFF: undefined,
  GIT_DIFF_OPTS: undefined,
  GIT_DEFAULT_HASH: undefined,
  GIT_DEFAULT_REF_FORMAT: undefined,
};

/**
 * And its real contents, whatever the project's own git settings say: they are a file in it, which
 * its agents can write too.
 */
export const GIT_ENV: NodeJS.ProcessEnv = {
  ...THAT_FOLDER,
  // What a partial clone lacks isn't fetched on the way.
  GIT_NO_LAZY_FETCH: "1",
  // A look at the project writes nothing.
  GIT_OPTIONAL_LOCKS: "0",
  // Both show another history in place of the one a push sends.
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_GRAFT_FILE: devNull,
};

/**
 * The settings that change what git prints, or what it leaves out, at the value this code reads
 * by. Each was seen to garble a file's name, hide a file or change a count, or could in another
 * version. `--no-ext-diff` and `--no-textconv` go with every diff besides, since a project's
 * attributes choose those.
 */
const PINNED = [
  ...["ui", "grep", "diff", "status", "branch"].map((part) => `color.${part}=false`),
  "core.quotePath=false",
  "grep.lineNumber=false",
  "grep.column=false",
  "grep.fullName=false",
  "grep.patternType=default",
  // A file beside the commits that says what their parents are, instead of the commits.
  "core.commitGraph=false",
  "log.showRoot=true",
  "log.showSignature=false",
  "log.diffMerges=separate",
  "log.follow=false",
  "diff.relative=false",
  "diff.renames=false",
  "i18n.logOutputEncoding=UTF-8",
  "status.showUntrackedFiles=normal",
  "status.branch=false",
  "status.relativePaths=false",
  "submodule.recurse=false",
  "advice.graftFileDeprecated=false",
].flatMap((setting) => ["-c", setting]);

/**
 * With every command, and with what it starts, such as a hook: no clean-up of the repository, which
 * removes what git finds no use for, and no program that stays to watch the folder.
 */
const QUIET = ["gc.auto=0", "maintenance.auto=false", "core.fsmonitor=false"].flatMap((setting) => [
  "-c",
  setting,
]);

/** The project's hooks are for its commits (`plainGit`), not for looks at it. */
const NO_HOOKS = ["-c", `core.hooksPath=${devNull}`];

export interface GitFacts {
  isRepo: boolean;
  /** Null outside a repository or on a detached HEAD. */
  branch: string | null;
  /** The commit checked out; null before the first one. */
  head: string | null;
  commits: number;
  identity: { name: string; email: string } | null;
}

/** Runs git in a repository that borrows the project's objects (`setup-borrow.ts`). */
export interface BorrowedExec extends Exec {
  readonly isBorrowed: true;
}

export function runGit(
  exec: Exec,
  dir: string,
  args: string[],
  { env, ...opts }: ExecOptions = {},
): Promise<ExecResult> {
  // Someone looking into git's own workings: it writes them where its errors are read.
  const tracing = Object.keys(process.env).filter((name) =>
    /^GIT_(TRACE|CURL_VERBOSE)/i.test(name),
  );
  const quiet = Object.fromEntries(tracing.map((name) => [name, undefined]));
  const all = { ...GIT_ENV, ...quiet, ...env };
  const settings = [...PINNED, ...QUIET, ...("isBorrowed" in exec ? [] : NO_HOOKS)];
  return exec("git", ["-C", dir, ...settings, ...args], { timeoutMs: 30_000, ...opts, env: all });
}

/** Git as the person runs it in the project, with its settings and hooks; must succeed. */
export async function plainGit(
  exec: Exec,
  dir: string,
  args: string[],
  opts: ExecOptions = {},
): Promise<void> {
  const env = { ...THAT_FOLDER, ...opts.env };
  const result = await exec("git", ["-C", dir, ...QUIET, ...args], { ...opts, env });
  if (result.code !== 0) throw new ServiceError(502, "git_failed", reasonOf(result));
}

/** A git command that must succeed; its error names the reason, without credentials in URLs. */
export async function git(
  exec: Exec,
  dir: string,
  args: string[],
  opts: ExecOptions = {},
): Promise<string> {
  const result = await runGit(exec, dir, args, opts);
  if (result.notFound) throw new ServiceError(503, "git_missing", "Git is not installed.");
  if (result.code !== 0) throw new ServiceError(502, "git_failed", reasonOf(result));
  return result.stdout;
}

/** The end of what git said, or that it took too long. */
export function reasonOf(result: ExecResult): string {
  if (result.timedOut) return "Git took too long to answer.";
  const said = result.stderr.trim() || result.stdout.trim();
  return redactUrls(said.split("\n").slice(-6).join("\n")) || "Git failed without a reason.";
}

/**
 * One line of output, or null when git itself says there is none: it exits with 1 and says
 * nothing. A git that takes too long, or can't read what it was asked for, is an error, since
 * "no answer" read as "no" would have a repository with commits taken for an empty one.
 */
export async function gitAnswer(exec: Exec, dir: string, args: string[]): Promise<string | null> {
  const result = await runGit(exec, dir, args);
  if (result.notFound) throw new ServiceError(503, "git_missing", "Git is not installed.");
  if (result.code === 1 && !result.stderr.trim()) return null;
  if (result.code !== 0) throw new ServiceError(502, "git_failed", reasonOf(result));
  return result.stdout.trim() || null;
}

/**
 * One line of output, or null for any other outcome. Only where "I couldn't tell" may be shown as
 * "no", never where something is done about it (`gitAnswer`).
 */
export async function gitLine(exec: Exec, dir: string, args: string[]): Promise<string | null> {
  const result = await runGit(exec, dir, args);
  return result.code === 0 ? result.stdout.trim() || null : null;
}

/** NUL-separated paths. */
export async function gitPaths(
  exec: Exec,
  dir: string,
  args: string[],
  opts: ExecOptions = {},
): Promise<string[]> {
  const out = await git(exec, dir, args, { maxOutput: LIST_MAX, timeoutMs: 120_000, ...opts });
  if (out.length >= LIST_MAX) {
    throw conflict("There are too many files to check for secrets", "too_many_files");
  }
  return out.split("\0").filter(Boolean);
}

/**
 * Whether `dir` is the root of a repository of its own; false when no repository is there or
 * above it. Refused: a folder inside someone else's checkout, and a repository git can't read,
 * where a new one would only hide the problem.
 */
export async function ownRepository(exec: Exec, dir: string): Promise<boolean> {
  const found = await runGit(exec, dir, ["rev-parse", "--show-toplevel"]);
  if (found.notFound) return false;
  if (found.code !== 0) {
    if (detectPlainFolder(dir)) return false;
    throw conflict(
      `Git can't read the repository at or above ${dir}, so nothing was done there: ${reasonOf(found)}`,
      "git_unreadable",
    );
  }
  const root = resolve(found.stdout.trim());
  if (sameRealPath(root, dir)) return true;
  throw conflict(
    `${dir} has no git repository of its own: it is part of the one at ${root}. Working there would commit and publish files from outside the project, so nothing was done. Ways on: add ${root} to CodeDen as the project instead, move this folder out of that repository, or, to keep it there with a history of its own, run \`git init\` in it yourself.`,
    "not_own_repository",
  );
}

/**
 * Refuse a linked worktree: its remotes are those of the checkout it belongs to, so a repository
 * created for one would be the other's too.
 */
export async function refuseLinkedWorktree(exec: Exec, dir: string): Promise<void> {
  const found = await git(exec, dir, ["rev-parse", "--git-dir", "--git-common-dir"]);
  const [own = "", shared = ""] = found.trim().split("\n");
  if (sameRealPath(resolve(dir, own.trim()), resolve(dir, shared.trim()))) return;
  throw conflict(
    `${dir} is a second checkout (a linked worktree) of the repository at ${resolve(dir, shared.trim())}, and a GitHub repository would belong to both. Nothing was created. Add the main checkout's folder to CodeDen as the project and create it from there.`,
    "linked_worktree",
  );
}

/** GitHub takes no repository in git's newer format, and no history that ends in the middle. */
export async function refuseUnfit(exec: Exec, dir: string): Promise<void> {
  const [format, shallow] = await Promise.all([
    git(exec, dir, ["rev-parse", "--show-object-format"]),
    git(exec, dir, ["rev-parse", "--is-shallow-repository"]),
  ]);
  if (format.trim() !== "sha1") {
    throw conflict(
      `This project's git repository uses the ${format.trim()} format, which GitHub doesn't take, so nothing was created.`,
      "object_format",
    );
  }
  if (shallow.trim() !== "true") return;
  throw conflict(
    "This project is a shallow clone: only the newest part of its history is on this computer, and GitHub takes a history only as a whole. Nothing was created. Get the rest in a terminal with `git fetch --unshallow`, or clone it again without `--depth`, then try again.",
    "shallow_clone",
  );
}

/** Whether every commit and every file on the way to `commit` is on this computer. */
export async function refuseIncomplete(
  exec: BorrowedExec,
  dir: string,
  commit: string,
): Promise<void> {
  const walk = ["rev-list", "--objects", "--quiet", commit];
  const result = await runGit(exec, dir, walk, { timeoutMs: 120_000 });
  if (result.code === 0) return;
  if (!/missing|bad object|unable to read|not a valid object/i.test(result.stderr)) {
    throw new ServiceError(502, "git_failed", reasonOf(result));
  }
  throw conflict(
    "Parts of this project's history aren't on this computer, as in a partial clone (`git clone --filter`), so it can't be checked or pushed. Nothing was created. Clone it again in full from where it came from, then try again.",
    "incomplete_history",
  );
}

export async function countCommits(exec: Exec, dir: string, commit: string): Promise<number> {
  return Number(await git(exec, dir, ["rev-list", "--count", commit]));
}

/** The commit checked out; null only when the branch has none yet. */
async function readHead(exec: Exec, dir: string): Promise<string | null> {
  const head = await gitAnswer(exec, dir, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (head) return head;
  // Git answers the same for a branch whose record a crash left empty, and only warns about it
  // here. Its commits are still there, so it is no new repository.
  const branches = await runGit(exec, dir, ["for-each-ref", "refs/heads"]);
  if (branches.code === 0 && !branches.stderr.trim()) return null;
  throw conflict(
    `Git can't read this repository's branches, so nothing was done in ${dir}: ${reasonOf(branches)}`,
    "git_unreadable",
  );
}

/** What the project's git settings say for the names that match, from every place git reads. */
export async function gitSettings(
  exec: Exec,
  dir: string,
  pattern: string,
  scope: string[] = [],
): Promise<{ name: string; value: string }[]> {
  const said = await gitAnswer(exec, dir, ["config", ...scope, "-z", "--get-regexp", pattern]);
  // Each as `<name>\n<value>`.
  return (said ?? "").split("\0").flatMap((entry) => {
    const end = entry.indexOf("\n");
    return end > 0 ? [{ name: entry.slice(0, end), value: entry.slice(end + 1) }] : [];
  });
}

/** The project's `origin` as git has it; null without one. */
export function readOrigin(exec: Exec, dir: string): Promise<string | null> {
  return gitAnswer(exec, dir, ["config", "--get", "remote.origin.url"]);
}

/** Whether anything was ever pushed to `origin` from here, or fetched from it. */
export async function knowsOrigin(exec: Exec, dir: string): Promise<boolean> {
  return (await git(exec, dir, ["for-each-ref", "--count=1", "refs/remotes/origin"])) !== "";
}

export async function readGit(exec: Exec, dir: string): Promise<GitFacts> {
  const [isRepo, name, email] = await Promise.all([
    ownRepository(exec, dir),
    gitAnswer(exec, dir, ["config", "--get", "user.name"]),
    gitAnswer(exec, dir, ["config", "--get", "user.email"]),
  ]);
  const identity = name && email ? { name, email } : null;
  if (!isRepo) {
    return { isRepo, branch: null, head: null, commits: 0, identity };
  }
  // First: it says what is wrong with a damaged repository.
  const head = await readHead(exec, dir);
  const branch = await gitAnswer(exec, dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const commits = head ? await countCommits(exec, dir, head) : 0;
  return {
    isRepo,
    branch,
    head,
    commits,
    identity,
  };
}

/** How many files are changed or new since the last commit. */
export async function uncommittedFiles(exec: Exec, dir: string): Promise<number> {
  const look = ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"];
  return (await gitPaths(exec, dir, look)).length;
}

/** Whether `file` (relative to the root) is in the last commit exactly as it is on disk. */
export async function isCommitted(exec: Exec, dir: string, file: string): Promise<boolean> {
  const there = await git(exec, dir, ["ls-tree", "HEAD", "--", gitPath(file)]);
  const id = /^\d+ blob ([0-9a-f]+)\t/.exec(there)?.[1];
  return id !== undefined && id === (await git(exec, dir, ["hash-object", gitPath(file)])).trim();
}

/** A path in the project as git writes it. */
export const gitPath = (file: string) => file.replaceAll("\\", "/").replace(/^\.\//, "");

/** Start a repository in `dir`, on `main`. */
export async function initRepository(exec: Exec, dir: string): Promise<void> {
  // GitHub takes no other object format, whatever the person's git makes by default.
  await git(exec, dir, ["init", "--quiet", "--object-format=sha1", "--initial-branch=main"]);
}
