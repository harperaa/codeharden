import type { Exec } from "../../services/exec";

/** What the dialog shows about the code it is about to run. */
export interface GitFacts {
  branch: string | null;
  head: string | null;
  /** Files that differ from the default branch: committed, uncommitted and new. Null: unknown. */
  changed: string[] | null;
}

const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];

/**
 * Read the worktree's branch, head and changed files with git, read-only. What changed is what
 * the build would contain that the default branch doesn't: the branch's commits since it left the
 * default branch, plus uncommitted and untracked files (the build runs on the folder as it is).
 */
export async function gitFacts(
  exec: Exec,
  worktree: string,
  defaultBranch: string | null,
): Promise<GitFacts> {
  const git = (args: string[]) =>
    exec("git", [...NO_HOOKS, "-C", worktree, ...args], { timeoutMs: 30_000 });
  const headRes = await git(["rev-parse", "HEAD"]);
  const head =
    headRes.code === 0 && /^[0-9a-f]{40}$/.test(headRes.stdout.trim())
      ? headRes.stdout.trim()
      : null;
  const branchRes = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = branchRes.code === 0 ? branchRes.stdout.trim() || null : null;
  if (!head || !defaultBranch) return { branch, head, changed: null };
  // No rename detection: a file moved out of a protected path is listed under both names.
  const committed = await git([
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    `${defaultBranch}...HEAD`,
    "--",
  ]);
  const working = await git(["diff", "--name-only", "--no-renames", "-z", "HEAD", "--"]);
  const untracked = await git(["ls-files", "--others", "--exclude-standard", "-z"]);
  if ([committed, working, untracked].some((r) => r.code !== 0)) {
    return { branch, head, changed: null };
  }
  const names = [committed, working, untracked].flatMap((r) =>
    r.stdout.split("\0").filter((n) => n.length > 0),
  );
  return { branch, head, changed: [...new Set(names)].sort() };
}
