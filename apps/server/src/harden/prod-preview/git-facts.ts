import type { Exec } from "../../services/exec";

/** What the dialog shows about the code it is about to run. */
export interface GitFacts {
  branch: string | null;
  head: string | null;
  /** The base branch's commit the changes are counted from, and where it was read. */
  baseCommit: string | null;
  baseFrom: "remote" | "local" | null;
  /** Files the head commit changes from the base commit. Null: unknown. */
  changed: string[] | null;
  /**
   * At a start: the base commit the request named is neither the base branch's commit read now
   * nor one before it, so it isn't one the app would have shown. The start is refused.
   */
  baseRefused: boolean;
}

const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
const SHA = /^[0-9a-f]{40}$/;

/**
 * A base branch's name the app may hand to git: plain branch characters, no leading `-` (git would
 * read it as an option), no `..`, no trailing `.lock`. The project's base branch is a field an
 * agent can set, so anything else counts as unknown.
 */
export function plainBranch(name: string | null): string | null {
  if (!name) return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return null;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/")) return null;
  if (name.includes("..") || name.includes("//") || name.endsWith(".lock")) return null;
  return name;
}

type Git = (args: string[]) => ReturnType<Exec>;

/**
 * The base branch's commit, read where the session's agent can't move it: the project's remote
 * (`git ls-remote origin refs/heads/<branch>`), fetched by id when the repository lacks it. Only a
 * project without a remote falls back to its local branch. Null: it couldn't be read.
 */
async function baseCommit(
  git: Git,
  branch: string,
): Promise<{ sha: string; from: "remote" | "local" } | null> {
  const hasOrigin = (await git(["remote", "get-url", "origin"])).code === 0;
  if (hasOrigin) {
    const listed = await git(["ls-remote", "--quiet", "origin", `refs/heads/${branch}`]);
    const sha = listed.code === 0 ? listed.stdout.trim().split(/\s+/)[0] : undefined;
    if (!sha || !SHA.test(sha)) return null;
    if ((await git(["cat-file", "-e", `${sha}^{commit}`])).code !== 0) {
      const fetched = await git(["fetch", "--quiet", "--no-tags", "origin", sha]);
      if (fetched.code !== 0) return null;
    }
    return { sha, from: "remote" };
  }
  const local = await git([
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `refs/heads/${branch}^{commit}`,
  ]);
  const sha = local.code === 0 ? local.stdout.trim() : "";
  return SHA.test(sha) ? { sha, from: "local" } : null;
}

/**
 * Read the worktree's branch and head commit, and what that commit changes from the base branch,
 * with git (nothing is changed but, when needed, fetching the base commit by id). `pinnedBase` is
 * the base commit a start's request names (the one the dialog showed): the changes are counted
 * from it, so the base branch moving on can't hide them, but only when it is the base branch's
 * commit read again now, or one before it. Any other commit (the head itself, say) refuses the
 * start (`baseRefused`). Uncommitted work isn't part of the build, so it isn't counted.
 */
export async function gitFacts(
  exec: Exec,
  worktree: string,
  defaultBranch: string | null,
  pinnedBase: string | null = null,
): Promise<GitFacts> {
  const git: Git = (args) =>
    exec("git", [...NO_HOOKS, "-C", worktree, ...args], { timeoutMs: 60_000 });
  const headRes = await git(["rev-parse", "HEAD"]);
  const head = headRes.code === 0 && SHA.test(headRes.stdout.trim()) ? headRes.stdout.trim() : null;
  const branchRes = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = branchRes.code === 0 ? branchRes.stdout.trim() || null : null;
  const unknown = {
    branch,
    head,
    baseCommit: null,
    baseFrom: null,
    changed: null,
    baseRefused: false,
  };
  const name = plainBranch(defaultBranch);
  if (!head || !name) return unknown;
  const read = await baseCommit(git, name);
  let base = read;
  if (pinnedBase !== null) {
    const known = read !== null && SHA.test(pinnedBase);
    const before =
      known &&
      (pinnedBase === read.sha ||
        (
          await git([
            "merge-base",
            "--is-ancestor",
            "--end-of-options",
            `${pinnedBase}^{commit}`,
            read.sha,
          ])
        ).code === 0);
    if (!before) return { ...unknown, baseRefused: true };
    base = { sha: pinnedBase, from: read.from };
  }
  if (!base) return unknown;
  // No rename detection: a file moved out of a protected path is listed under both names.
  const diff = await git([
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    "--end-of-options",
    `${base.sha}...${head}`,
    "--",
  ]);
  if (diff.code !== 0) return { ...unknown, baseCommit: base.sha, baseFrom: base.from };
  const names = diff.stdout.split("\0").filter((n) => n.length > 0);
  return {
    branch,
    head,
    baseCommit: base.sha,
    baseFrom: base.from,
    changed: [...new Set(names)].sort(),
    baseRefused: false,
  };
}
