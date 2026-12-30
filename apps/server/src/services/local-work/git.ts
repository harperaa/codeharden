import { existsSync } from "node:fs";
import type { GithubPrDiffFile } from "@codeden/contracts";
import { hardenPatches } from "../../harden/local-work";
import { conflict, ServiceError } from "../errors";
import type { Exec } from "../exec";
import { git, gitAnswer, reasonOf, runGit } from "../factory/setup-git";
import { toUnifiedPatch } from "../github/pr-files";

/**
 * Git for local work (§9, Local projects). Merges are worked out in git's object store
 * (`merge-tree`), never in anyone's folder; the default branch then moves forward to the result.
 */

/** The largest diff read; a change past it is listed without patches. */
const DIFF_MAX = 32 * 1024 * 1024;
const MERGE_MS = 2 * 60_000;
/** The same files, one patch for each, whatever the project's git settings say. */
const DIFF_HOW = [
  "--no-ext-diff",
  "--no-textconv",
  "--find-renames",
  "--submodule=short",
  "--ignore-submodules=none",
];

/** `merge-tree` follows `diff.renames`, which `runGit` turns off for its plain listings. */
const RENAMES = ["-c", "merge.renames=true"];

/** `merge-tree --write-tree` came with it. */
const GIT_NEEDED = [2, 38] as const;

/** Why this computer's Git can't keep a factory's work here; null when it can. */
export async function gitTooOld(exec: Exec): Promise<string | null> {
  const { stdout } = await exec("git", ["--version"], { timeoutMs: 10_000 });
  const [, major, minor] = /(\d+)\.(\d+)/.exec(stdout) ?? [];
  if (major === undefined) return null;
  const [needsMajor, needsMinor] = GIT_NEEDED;
  const isNewer = Number(major) > needsMajor;
  if (isNewer || (Number(major) === needsMajor && Number(minor) >= needsMinor)) return null;
  return `a factory that isn't on GitHub needs Git ${GIT_NEEDED.join(".")} or newer, and you have ${major}.${minor}`;
}

/** A file of a change, with git's own record of it: modes and object ids before and after. */
export interface ChangedFile extends GithubPrDiffFile {
  entry: string;
}

export type MergedTree = { tree: string } | { conflicts: string[] };

/** The default branch moved while a merge was made on top of it: the same merge works again. */
export const mainMoved = () =>
  new ServiceError(409, "local_main_moved", "The base branch was modified. Try the merge again.");

export class LocalGit {
  constructor(private readonly exec: Exec) {}

  /** The commit a name stands for; null when there is none. */
  commit(dir: string, rev: string): Promise<string | null> {
    return gitAnswer(this.exec, dir, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  }

  async branch(dir: string, name: string): Promise<string> {
    const sha = await this.commit(dir, `refs/heads/${name}`);
    if (!sha) throw conflict(`The project has no branch ${name}`, "no_branch");
    return sha;
  }

  async tree(dir: string, commit: string): Promise<string> {
    return (await git(this.exec, dir, ["rev-parse", `${commit}^{tree}`])).trim();
  }

  mergeBase(dir: string, a: string, b: string): Promise<string | null> {
    return gitAnswer(this.exec, dir, ["merge-base", a, b]);
  }

  async commitsSince(dir: string, base: string, head: string): Promise<number> {
    return Number(await git(this.exec, dir, ["rev-list", "--count", `${base}..${head}`]));
  }

  /** The commit the branch was at, by commit date. */
  commitAt(dir: string, branch: string, at: string): Promise<string | null> {
    const args = ["rev-list", "-1", `--before=${at}`, `refs/heads/${branch}`, "--"];
    return gitAnswer(this.exec, dir, args);
  }

  /** The newest commits of a change, oldest first. */
  async log(dir: string, base: string, head: string, max = 50) {
    const format = ["log", `--max-count=${max}`, "--format=%H%x00%s", `${base}..${head}`, "--"];
    const out = await git(this.exec, dir, format);
    return out
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [sha = "", message = ""] = line.split("\0");
        return { sha, message };
      })
      .reverse();
  }

  /**
   * What merging `theirs` into `ours` gives, without touching a folder: the files as a tree, or
   * the ones that conflict.
   */
  async mergeTree(dir: string, ours: string, theirs: string): Promise<MergedTree> {
    const how = ["merge-tree", "--write-tree", "--name-only", "--no-messages"];
    const result = await runGit(this.exec, dir, [...RENAMES, ...how, ours, theirs], {
      timeoutMs: MERGE_MS,
    });
    const [tree = "", ...files] = result.stdout.split("\n").filter(Boolean);
    if (result.code === 0 && tree) return { tree };
    if (result.code === 1 && tree) return { conflicts: [...new Set(files)] };
    if (result.code === 129) {
      throw conflict(
        `Your Git is too old to merge this here: it takes Git ${GIT_NEEDED.join(".")} or newer. Update Git, then try again.`,
        "git_too_old",
      );
    }
    throw new ServiceError(502, "git_failed", reasonOf(result));
  }

  /** A commit of `tree` on top of `parent`, as the person; nothing points at it yet. */
  async commitTree(dir: string, tree: string, parent: string, message: string): Promise<string> {
    const args = ["commit-tree", tree, "-p", parent, "-F", "-"];
    const result = await runGit(this.exec, dir, args, { input: message });
    if (result.code === 0) return result.stdout.trim();
    if (/tell me who you are|empty ident/i.test(result.stderr)) {
      throw conflict(
        'Git doesn\'t know who you are, so it can\'t make a commit. In a terminal, run `git config --global user.name "Your name"` and `git config --global user.email "you@example.com"`, then try again.',
        "git_identity_missing",
      );
    }
    throw new ServiceError(502, "git_failed", reasonOf(result));
  }

  /** Keep a commit whatever happens to its branch. */
  async keep(dir: string, name: string, commit: string): Promise<void> {
    await git(this.exec, dir, ["update-ref", `refs/codeden/${name}`, commit]);
  }

  /**
   * Move `branch` forward from `from` to `to`, a commit made on top of it. The folder that has it
   * checked out follows, and keeps every uncommitted change in it: git refuses when `to` changes
   * one of those files, or a file git ignores there, and then nothing moves. A branch that moved
   * meanwhile is left alone.
   */
  async advance(dir: string, branch: string, from: string, to: string): Promise<void> {
    const at = await this.checkoutOf(dir, branch);
    if (!at) {
      const ref = `refs/heads/${branch}`;
      const moved = await runGit(this.exec, dir, ["update-ref", "-m", "codeden", ref, to, from]);
      if (moved.code !== 0) throw mainMoved();
      return;
    }
    const how = ["merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "--quiet", to];
    // Its refusal is read below, so it is asked for in English.
    const result = await runGit(this.exec, at, how, {
      timeoutMs: MERGE_MS,
      env: { LC_ALL: "C" },
    });
    if (result.code === 0) return;
    // The second is said of a whole folder.
    if (/would be overwritten|would lose untracked files/i.test(result.stderr)) {
      const files = result.stderr.split("\n").flatMap((l) => (/^\t/.test(l) ? [l.trim()] : []));
      const named = `${files.slice(0, 5).join(", ")}${files.length > 5 ? ` and ${files.length - 5} more` : ""}`;
      throw conflict(
        `You have changes in ${at} that aren't committed, in files this one changes too: ${named}. Commit them or put them aside, and it merges. Nothing was overwritten.`,
        "local_checkout_dirty",
      );
    }
    if (/fast-forward|\.lock|unmerged|not concluded/i.test(result.stderr)) throw mainMoved();
    throw new ServiceError(502, "git_failed", reasonOf(result));
  }

  /** The folder a branch is checked out in; null when it is in none. */
  private async checkoutOf(dir: string, branch: string): Promise<string | null> {
    const listed = await git(this.exec, dir, ["worktree", "list", "--porcelain", "-z"]);
    for (const entry of listed.split("\0\0")) {
      const lines = entry.split("\0").filter(Boolean);
      const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
      if (path && lines.includes(`branch refs/heads/${branch}`) && existsSync(path)) return path;
    }
    return null;
  }

  /** Every file that differs between two commits, with its patch. */
  async diff(dir: string, base: string, head: string): Promise<ChangedFile[]> {
    const between = (...how: string[]) =>
      git(this.exec, dir, ["diff", ...DIFF_HOW, ...how, base, head, "--"], {
        maxOutput: DIFF_MAX,
        timeoutMs: MERGE_MS,
      });
    const [raw, numbers, patches] = await Promise.all([
      between("--raw", "-z", "--no-abbrev"),
      between("--numstat", "-z"),
      between("--patch"),
    ]);
    // Cut short, it would leave files out.
    if (raw.length >= DIFF_MAX) {
      throw conflict("This pull request changes too many files to list them", "too_many_files");
    }
    const counts = lineCounts(numbers);
    const files = rawFiles(raw);
    // Cut short, its last file would look like a whole one.
    const hunks = patches.length < DIFF_MAX ? hardenPatches(patches, files) : [];
    return files.map((file, n) => {
      const { additions, deletions } = counts[n] ?? { additions: 0, deletions: 0 };
      const { entry, ...named } = file;
      return {
        ...named,
        additions,
        deletions,
        entry,
        patch: toUnifiedPatch(named, hunks[n]),
      };
    });
  }
}

const STATUS: Record<string, string> = { A: "added", D: "removed", R: "renamed", C: "copied" };

/** `git diff --raw -z`: `:<modes> <old sha> <new sha> <status>`, then its path or two. */
function rawFiles(raw: string) {
  const fields = raw.split("\0");
  const files: { path: string; previousPath?: string; status: string; entry: string }[] = [];
  for (let i = 0; i < fields.length; ) {
    const head = fields[i++];
    if (!head?.startsWith(":")) continue;
    const [, , , , code = "M"] = head.split(" ");
    const first = fields[i++] ?? "";
    const isMoved = code.startsWith("R") || code.startsWith("C");
    const path = isMoved ? (fields[i++] ?? "") : first;
    files.push({
      path,
      ...(isMoved ? { previousPath: first } : {}),
      status: STATUS[code.charAt(0)] ?? "modified",
      entry: head,
    });
  }
  return files;
}

/** `git diff --numstat -z`, in the same order; binary files count no lines. */
function lineCounts(numbers: string) {
  const fields = numbers.split("\0");
  const counts: { additions: number; deletions: number }[] = [];
  for (let i = 0; i < fields.length; ) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[i++] ?? "");
    if (!match) continue;
    // A renamed file's two names follow in fields of their own.
    if (match[3] === "") i += 2;
    counts.push({ additions: Number(match[1]) || 0, deletions: Number(match[2]) || 0 });
  }
  return counts;
}
