import { type GitHubRepo, PROD_PREVIEW_SENSITIVE_GLOBS } from "@codeden/contracts";
import { parseGitHubRemote } from "../../services/projects/detect";
import { addSource, type GitRun, type IsolatedGit, UPLOAD_PACK } from "./isolated-git";

/** What the dialog shows about the code it is about to run. */
export interface GitFacts {
  branch: string | null;
  head: string | null;
  /** The base branch: the recorded repository's default branch, as GitHub says now. */
  defaultBranch: string | null;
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
   * Git's own answer to whether the commit changes a path the sensitive globs name, asked without
   * listing every file (`diff-tree --quiet` with the pathspecs). Null: git couldn't answer.
   */
  sensitiveChanged: boolean | null;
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
  /** The worktree's `HEAD` names something other than a commit (a tag object, say). */
  headNotCommit?: boolean;
}

/** Where the base is read: the project's repository as the app recorded it, never git config. */
export interface RecordedRepository {
  /** `owner/repo`. */
  repository: string;
  /** The address `ls-remote` and `fetch` use. */
  url: string;
  /** The default branch the record names (shown when GitHub can't be asked). */
  defaultBranch: string;
}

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
 * The project's GitHub repository as the app recorded it (`Project.github`), never the worktree's
 * git config, which an agent can change. The address is the https one built from the recorded
 * owner and name, which the app's own GitHub sign-in works with, so no address an agent wrote
 * reaches git.
 */
export function recordedRepository(github: GitHubRepo | undefined): RecordedRepository | null {
  if (!github || !NAME.test(github.owner) || !NAME.test(github.repo)) return null;
  const branch = plainBranch(github.defaultBranch);
  if (!branch) return null;
  const path = `${github.owner}/${github.repo}`;
  return { repository: path, url: `https://github.com/${path}.git`, defaultBranch: branch };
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

/** `ls-remote --symref <where> HEAD`: the branch HEAD names and its commit, or nulls. */
export function parseSymref(stdout: string): { branch: string | null; sha: string | null } {
  let branch: string | null = null;
  let sha: string | null = null;
  for (const line of stdout.split("\n")) {
    const ref = /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(line.trim());
    if (ref?.[1]) branch = plainBranch(ref[1]);
    const id = /^([0-9a-f]{40})\tHEAD$/.exec(line.trim());
    if (id?.[1]) sha = id[1];
  }
  return { branch, sha };
}

/** True when `sha` names a commit the check's repository holds. */
async function holds(run: GitRun, sha: string): Promise<boolean> {
  return (await run(["cat-file", "-e", `${sha}^{commit}`])).code === 0;
}

/**
 * Fetch `ref` from the remote named `remote` into the check's repository, commits and trees only
 * (a file's contents are fetched by its id when a check reads it, `readFilesAtCommit`; git never
 * fetches a missing object by itself here). False when the fetch failed or didn't give
 * `expected`.
 */
async function fetchCommit(
  run: GitRun,
  remote: string,
  ref: string,
  expected: string,
  fetchWith: GitRun = run,
): Promise<boolean> {
  const fetched = await fetchWith([
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    "--filter=blob:none",
    remote,
    ref,
  ]);
  return fetched.code === 0 && (await holds(run, expected));
}

/** The most changed files a check lists; a commit that changes more can't be told. */
export const MAX_CHANGED_FILES = 100_000;

/**
 * Where `head` branched from `base` (what `base...head` compares from), or null when git couldn't
 * tell. The comparisons below are of trees only (`diff-tree`), which never need a file's
 * contents: the check's repository holds commits and trees, and git fetches nothing by itself.
 */
async function mergeBase(run: GitRun, base: string, head: string): Promise<string | null> {
  const res = await run(["merge-base", "--end-of-options", base, head]);
  const sha = res.code === 0 ? res.stdout.trim().split("\n")[0] : undefined;
  return sha && SHA.test(sha) ? sha : null;
}

/**
 * The files `head` changes from `base`, or null when git couldn't tell: it failed, its output was
 * cut off (`OUTPUT_CAP`) or named more than `MAX_CHANGED_FILES`.
 */
async function changedFrom(run: GitRun, base: string, head: string): Promise<string[] | null> {
  const from = await mergeBase(run, base, head);
  if (!from) return null;
  // No rename detection: a file moved out of a protected path is listed under both names.
  const diff = await run([
    "diff-tree",
    "-r",
    "--name-only",
    "--no-renames",
    "-z",
    "--end-of-options",
    from,
    head,
    "--",
  ]);
  if (diff.code !== 0) return null;
  const names = diff.stdout.split("\0").filter((n) => n.length > 0);
  return names.length > MAX_CHANGED_FILES ? null : names;
}

/**
 * A glob of the app's matcher (`services/factory/globs.ts`: a pattern without a slash matches the
 * name in any folder, any case) as a git pathspec that matches the same files.
 */
export function globPathspec(glob: string): string {
  let p = glob.trim().replace(/^\.\//, "");
  if (!p.includes("/")) p = `**/${p}`;
  if (p.endsWith("/")) p = `${p}**`;
  return `:(glob,icase)${p}`;
}

/**
 * Git's own answer to whether `head` changes a path the sensitive globs name, from `base`: asked
 * with the pathspecs (`diff-tree --quiet`), so it doesn't depend on listing every changed file. Null when git
 * couldn't answer.
 */
async function sensitiveFrom(run: GitRun, base: string, head: string): Promise<boolean | null> {
  const from = await mergeBase(run, base, head);
  if (!from) return null;
  const quiet = await run([
    "diff-tree",
    "-r",
    "--quiet",
    "--no-renames",
    "--end-of-options",
    from,
    head,
    "--",
    ...PROD_PREVIEW_SENSITIVE_GLOBS.map(globPathspec),
  ]);
  return quiet.code === 0 ? false : quiet.code === 1 ? true : null;
}

/**
 * Read the worktree's branch and head commit, and what that commit changes from the base branch,
 * all in the check's own repository (`git`, `./isolated-git`): the head is listed and fetched from
 * the worktree by its id, the base branch's name and commit are read from the recorded repository
 * on GitHub (`ls-remote --symref HEAD`) and its commit fetched from there, and the comparisons
 * run in the check's repository, never in the worktree's. `recorded`: null for a project without
 * one, whose changes can't be told. `pinnedBase`: the base commit a start's request names (the one
 * the dialog showed); it must be the base branch's commit read again now, or one before it (any
 * other refuses the start: `baseRefused`); when the branch has moved on from it, the changes are
 * counted from both. Anything that fails, times out or disagrees: the changes can't be told.
 * Uncommitted work isn't part of the build, so it isn't counted.
 */
export async function gitFacts(
  git: IsolatedGit,
  worktree: string,
  recorded: RecordedRepository | null,
  pinnedBase: string | null = null,
): Promise<GitFacts> {
  const run = git.scratch;
  const unknown: GitFacts = {
    branch: null,
    head: null,
    defaultBranch: recorded?.defaultBranch ?? null,
    baseCommit: null,
    baseFrom: null,
    baseRepository: recorded?.repository ?? null,
    changed: null,
    sensitiveChanged: null,
    originMismatch: false,
    baseMoved: false,
    baseRefused: false,
  };
  // The head: what the worktree's HEAD names, fetched by its id.
  const listed = await run([
    "ls-remote",
    "--symref",
    `--upload-pack=${UPLOAD_PACK}`,
    "--",
    worktree,
    "HEAD",
  ]);
  const own = listed.code === 0 ? parseSymref(listed.stdout) : { branch: null, sha: null };
  if (!own.sha) return unknown;
  if (!(await addSource(run, worktree))) return unknown;
  if (!(await fetchCommit(run, "src", own.sha, own.sha))) return unknown;
  // The head must be a commit itself, not a tag (or anything else) that names one: what is
  // shown is what is built.
  const kind = await run(["cat-file", "-t", own.sha]);
  if (kind.code !== 0 || kind.stdout.trim() !== "commit")
    return { ...unknown, headNotCommit: true };
  const head = own.sha;
  const known = { ...unknown, branch: own.branch, head };
  if (!recorded) return known;

  // Only read, never followed: `origin` decides nothing but whether to warn and refuse.
  const origin = await git.in(worktree)(["config", "--no-includes", "--get", "remote.origin.url"]);
  if (origin.code !== 0 || !isRecorded(origin.stdout.trim(), recorded)) {
    return { ...known, originMismatch: true };
  }

  // The base: the recorded repository's default branch and its commit, as GitHub says now.
  // The app's GitHub sign-in goes to these two calls only.
  if ((await run(["remote", "add", "base", "--", recorded.url])).code !== 0) return known;
  const remote = await git.github(["ls-remote", "--symref", "--", recorded.url, "HEAD"]);
  const theirs = remote.code === 0 ? parseSymref(remote.stdout) : { branch: null, sha: null };
  if (!theirs.branch || !theirs.sha) return known;
  const tip = theirs.sha;
  const named = { ...known, defaultBranch: theirs.branch };
  const fetchedBase = await fetchCommit(
    run,
    "base",
    `refs/heads/${theirs.branch}`,
    tip,
    git.github,
  );
  if (!fetchedBase) return named;

  let base = tip;
  let baseMoved = false;
  if (pinnedBase !== null) {
    const before =
      SHA.test(pinnedBase) &&
      (pinnedBase === tip ||
        ((await holds(run, pinnedBase)) &&
          (
            await run([
              "merge-base",
              "--is-ancestor",
              "--end-of-options",
              `${pinnedBase}^{commit}`,
              tip,
            ])
          ).code === 0));
    if (!before) return { ...named, baseRefused: true };
    base = pinnedBase;
    baseMoved = pinnedBase !== tip;
  }
  const counted = { ...named, baseCommit: base, baseFrom: "remote" as const, baseMoved };
  const bases = [...new Set([base, tip])];
  const lists = await Promise.all(bases.map((from) => changedFrom(run, from, head)));
  const answers = await Promise.all(bases.map((from) => sensitiveFrom(run, from, head)));
  const sensitiveChanged = answers.includes(null) ? null : answers.includes(true);
  if (lists.some((l) => l === null)) return { ...counted, sensitiveChanged };
  return {
    ...counted,
    changed: [...new Set(lists.flat() as string[])].sort(),
    sensitiveChanged,
  };
}
