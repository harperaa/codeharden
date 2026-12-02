import type { GitHubRepo } from "@codeden/contracts";
import type { Exec } from "../../services/exec";
import { parseGitHubRemote } from "../../services/projects/detect";

/** What the dialog shows about the code it is about to run. */
export interface GitFacts {
  branch: string | null;
  head: string | null;
  /** The base branch's commit the changes are counted from, and where it was read. */
  baseCommit: string | null;
  baseFrom: "remote" | "local" | null;
  /** The repository the base was read from (`owner/repo`, the app's own record), or null. */
  baseRepository: string | null;
  /**
   * Files the head commit changes from the base commit (from both, when the base branch has
   * moved on since the dialog). Null: unknown, which asks for the second tick.
   */
  changed: string[] | null;
  /**
   * The worktree's `origin` isn't the repository the app recorded for the project. Agents can
   * change `origin`, so then what the branch changes can't be told, and credentials are refused.
   */
  originMismatch: boolean;
  /** At a start: the base branch has moved on from the commit the dialog showed. */
  baseMoved: boolean;
  /**
   * At a start: the base commit the request named is neither the base branch's commit read now
   * nor one before it, so it isn't one the app would have shown. The start is refused.
   */
  baseRefused: boolean;
}

/** Where the base is read: the project's repository as the app recorded it, never git config. */
export interface RecordedRepository {
  /** `owner/repo`. */
  repository: string;
  /** The address `ls-remote` and `fetch` use. */
  url: string;
  /** The base branch: the repository's default branch, as recorded. */
  defaultBranch: string;
}

const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9._-]+$/;

/**
 * A base branch's name the app may hand to git: plain branch characters, no leading `-` (git would
 * read it as an option), no `..`, no trailing `.lock`. Anything else counts as unknown.
 */
export function plainBranch(name: string | null): string | null {
  if (!name) return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return null;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/")) return null;
  if (name.includes("..") || name.includes("//") || name.endsWith(".lock")) return null;
  return name;
}

/**
 * The project's GitHub repository as the app recorded it (`Project.github`: written when the
 * project was added, and when a person checks it again or the app starts), never the worktree's
 * git config, which an agent can change. The address is built from the recorded owner and name
 * (ssh when the record is ssh, else https), so no address an agent wrote reaches git.
 */
export function recordedRepository(github: GitHubRepo | undefined): RecordedRepository | null {
  if (!github || !NAME.test(github.owner) || !NAME.test(github.repo)) return null;
  const branch = plainBranch(github.defaultBranch);
  if (!branch) return null;
  const path = `${github.owner}/${github.repo}`;
  const ssh = /^(?:git@|ssh:\/\/)/i.test(github.remoteUrl);
  return {
    repository: path,
    url: ssh ? `git@github.com:${path}.git` : `https://github.com/${path}.git`,
    defaultBranch: branch,
  };
}

/** Whether `origin` (as git reports it) is the recorded repository. */
function isRecorded(origin: string, recorded: RecordedRepository): boolean {
  if (origin === recorded.url) return true;
  const parsed = parseGitHubRemote(origin);
  return (
    parsed !== null &&
    `${parsed.owner}/${parsed.repo}`.toLowerCase() === recorded.repository.toLowerCase()
  );
}

type Git = (args: string[]) => ReturnType<Exec>;

/** The base branch's commit on the recorded repository, fetched by id when missing. */
async function baseCommit(git: Git, recorded: RecordedRepository): Promise<string | null> {
  const ref = `refs/heads/${recorded.defaultBranch}`;
  const listed = await git(["ls-remote", "--quiet", "--", recorded.url, ref]);
  const sha = listed.code === 0 ? listed.stdout.trim().split(/\s+/)[0] : undefined;
  if (!sha || !SHA.test(sha)) return null;
  if ((await git(["cat-file", "-e", `${sha}^{commit}`])).code !== 0) {
    const fetched = await git(["fetch", "--quiet", "--no-tags", "--", recorded.url, sha]);
    if (fetched.code !== 0) return null;
  }
  return sha;
}

/** The files `head` changes from `base`, or null when git couldn't tell. */
async function changedFrom(git: Git, base: string, head: string): Promise<string[] | null> {
  // No rename detection: a file moved out of a protected path is listed under both names.
  const diff = await git([
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    "--end-of-options",
    `${base}...${head}`,
    "--",
  ]);
  return diff.code === 0 ? diff.stdout.split("\0").filter((n) => n.length > 0) : null;
}

/**
 * Read the worktree's branch and head commit, and what that commit changes from the base branch,
 * with git (nothing is changed but, when needed, fetching the base commit by id). The base is
 * read from the recorded repository (`recorded`; null for a project without one, whose changes
 * can't be told). `pinnedBase` is the base commit a start's request names (the one the dialog
 * showed): it must be the base branch's commit read again now, or one before it (any other commit,
 * the head itself say, refuses the start: `baseRefused`). When the branch has moved on from it,
 * the changes are counted from both, so neither an older base nor a newer one hides a change.
 * Uncommitted work isn't part of the build, so it isn't counted.
 */
export async function gitFacts(
  exec: Exec,
  worktree: string,
  recorded: RecordedRepository | null,
  pinnedBase: string | null = null,
): Promise<GitFacts> {
  const git: Git = (args) =>
    exec("git", [...NO_HOOKS, "-C", worktree, ...args], { timeoutMs: 60_000 });
  const headRes = await git(["rev-parse", "HEAD"]);
  const head = headRes.code === 0 && SHA.test(headRes.stdout.trim()) ? headRes.stdout.trim() : null;
  const branchRes = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = branchRes.code === 0 ? branchRes.stdout.trim() || null : null;
  const unknown: GitFacts = {
    branch,
    head,
    baseCommit: null,
    baseFrom: null,
    baseRepository: recorded?.repository ?? null,
    changed: null,
    originMismatch: false,
    baseMoved: false,
    baseRefused: false,
  };
  if (!head || !recorded) return unknown;
  const origin = await git(["remote", "get-url", "origin"]);
  if (origin.code !== 0 || !isRecorded(origin.stdout.trim(), recorded)) {
    return { ...unknown, originMismatch: true };
  }
  const tip = await baseCommit(git, recorded);
  if (!tip) return unknown;
  let base = tip;
  let baseMoved = false;
  if (pinnedBase !== null) {
    const before =
      SHA.test(pinnedBase) &&
      (pinnedBase === tip ||
        (
          await git([
            "merge-base",
            "--is-ancestor",
            "--end-of-options",
            `${pinnedBase}^{commit}`,
            tip,
          ])
        ).code === 0);
    if (!before) return { ...unknown, baseRefused: true };
    base = pinnedBase;
    baseMoved = pinnedBase !== tip;
  }
  const known = { ...unknown, baseCommit: base, baseFrom: "remote" as const, baseMoved };
  const lists = await Promise.all(
    [...new Set([base, tip])].map((from) => changedFrom(git, from, head)),
  );
  if (lists.some((l) => l === null)) return known;
  return { ...known, changed: [...new Set(lists.flat() as string[])].sort() };
}
