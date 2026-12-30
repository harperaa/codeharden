import { devNull } from "node:os";
import type { Exec, ExecResult } from "../services/exec";

/**
 * The exact commits a reviewer compares (#230). A review prompt that says "compare with
 * `origin/<base>`" leaves the reviewer reading whatever that ref was at the repository's last
 * fetch, which can be weeks old: the diff then shows every change merged since, and the reviewer
 * asks for changes the pull request never made. So before a reviewer starts, the server fetches
 * the base branch (and the head) into the repository the reviewer's worktree uses, takes the merge
 * base of the head and the freshly fetched base, and the prompt names those commits.
 *
 * A failed fetch never blocks a review: it is logged, and the merge base is taken from this
 * computer's copy of the base (said so in the prompt). When no merge base can be had at all (the
 * head isn't here, git can't run), the result is null and the prompt keeps its branch wording.
 */

/** What the reviewer is told to diff. */
export interface ReviewBase {
  /** The base branch's name, for people reading the prompt. */
  baseBranch: string;
  /** The base branch's tip the merge base was taken from. */
  baseSha: string;
  /** The pull request's head commit. */
  headSha: string;
  /** `git merge-base <headSha> <baseSha>`: the diff's start. */
  mergeBase: string;
  /** True when the base was fetched just now; false: this computer's copy was used. */
  fresh: boolean;
}

export interface ReviewBaseRequest {
  /** A folder in the repository the reviewer's worktree uses (the project, or a worktree of it). */
  cwd: string;
  /** The pull request's base branch (`main`; an `origin/` prefix is dropped). */
  baseBranch: string;
  /** The head branch, fetched too when given. */
  headBranch?: string | null;
  /** The head: a full commit id, or a ref readable in `cwd` (`HEAD` in the author's worktree). */
  head: string;
}

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const FETCH_TIMEOUT_MS = 90_000;
const READ_TIMEOUT_MS = 30_000;

/** No hook, no file-system monitor, no `ext::` transport, no prompt for a credential. */
const SAFE = [
  "-c",
  `core.hooksPath=${devNull}`,
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.ext.allow=never",
];

/**
 * A branch name safe to put in a refspec: git's own rules, narrowed (no leading dash, no `..`,
 * no `@{`, no spaces or special characters, no trailing `.lock`, `/` or `.`).
 */
export function isSafeBranch(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 200 &&
    /^[A-Za-z0-9._/-]+$/.test(name) &&
    !name.startsWith("-") &&
    !name.startsWith("/") &&
    !name.endsWith("/") &&
    !name.endsWith(".") &&
    !name.endsWith(".lock") &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.split("/").some((part) => part.startsWith("."))
  );
}

/** Why a git step failed, in a few words. */
function why(res: ExecResult | null, error?: unknown): string {
  if (error !== undefined) return error instanceof Error ? error.message : String(error);
  if (!res) return "git couldn't run";
  if (res.code === null) return res.timedOut ? "timed out" : "couldn't run";
  const line = res.stderr.trim().split("\n")[0]?.slice(0, 200);
  return `exit ${res.code}${line ? `: ${line}` : ""}`;
}

/** Resolve the review's commits; null (logged) when no merge base can be had. */
export async function resolveReviewBase(
  exec: Exec,
  req: ReviewBaseRequest,
  log: (message: string) => void = () => {},
): Promise<ReviewBase | null> {
  const baseBranch = req.baseBranch.replace(/^origin\//, "");
  const say = (text: string) => log(`review base (${baseBranch}): ${text}`);
  if (!isSafeBranch(baseBranch)) {
    say("not a branch name that can be fetched; the prompt names the branch");
    return null;
  }
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  const git = async (args: string[], timeoutMs = READ_TIMEOUT_MS) => {
    try {
      return { res: await exec("git", [...SAFE, ...args], { cwd: req.cwd, timeoutMs, env }) };
    } catch (error) {
      return { res: null, error };
    }
  };
  const commitOf = async (ref: string): Promise<string | null> => {
    const { res } = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    const sha = res?.code === 0 ? res.stdout.trim() : "";
    return FULL_SHA.test(sha) ? sha : null;
  };

  const remoteBase = `refs/remotes/origin/${baseBranch}`;
  const refspecs = [`+refs/heads/${baseBranch}:${remoteBase}`];
  const headBranch = req.headBranch?.replace(/^origin\//, "") ?? null;
  if (headBranch && headBranch !== baseBranch && isSafeBranch(headBranch)) {
    refspecs.push(`+refs/heads/${headBranch}:refs/remotes/origin/${headBranch}`);
  }
  const fetched = await git(
    ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "origin", ...refspecs],
    FETCH_TIMEOUT_MS,
  );
  const fresh = fetched.res?.code === 0;
  if (!fresh) {
    say(`fetch failed (${why(fetched.res, fetched.error)}); using this computer's copy`);
  }

  // The head: a full id is fetched by itself when the branch didn't bring it (a fork's head).
  let headSha = FULL_SHA.test(req.head) ? req.head : await commitOf(req.head);
  if (headSha && !(await commitOf(headSha))) {
    const byId = await git(["fetch", "--quiet", "--no-tags", "origin", headSha], FETCH_TIMEOUT_MS);
    if (!(await commitOf(headSha))) {
      say(`the head ${headSha.slice(0, 12)} isn't here (${why(byId.res, byId.error)})`);
      headSha = null;
    }
  }
  if (!headSha) {
    if (!FULL_SHA.test(req.head)) say(`the head ${req.head} can't be read`);
    return null;
  }

  const baseSha = (await commitOf(remoteBase)) ?? (fresh ? null : await commitOf(baseBranch));
  if (!baseSha) {
    say("the base branch isn't here");
    return null;
  }
  const mb = await git(["merge-base", headSha, baseSha]);
  const mergeBase = mb.res?.code === 0 ? mb.res.stdout.trim() : "";
  if (!FULL_SHA.test(mergeBase)) {
    say(
      `no merge base of ${headSha.slice(0, 12)} and ${baseSha.slice(0, 12)} (${why(mb.res, mb.error)})`,
    );
    return null;
  }
  return { baseBranch, baseSha, headSha, mergeBase, fresh };
}

/** The command the reviewer reads the whole change with. */
export function reviewDiffCommand(b: ReviewBase): string {
  return `git diff ${b.mergeBase}...${b.headSha}`;
}

/**
 * The prompt's sentence naming the exact commits. Never a branch name to diff against: a local
 * copy of a branch can be weeks old.
 */
export function reviewBaseLine(b: ReviewBase): string {
  const where = b.fresh
    ? `\`origin/${b.baseBranch}\` as fetched just before you started (\`${b.baseSha}\`)`
    : `this computer's copy of \`origin/${b.baseBranch}\` (\`${b.baseSha}\`; fetching it failed, so it may be behind GitHub)`;
  return `Compare exact commits, not a branch name: the head is \`${b.headSha}\`, and its merge base with ${where} is \`${b.mergeBase}\`. Read the whole change with \`${reviewDiffCommand(b)}\` (and \`git log --oneline ${b.mergeBase}..${b.headSha}\`); don't diff against \`origin/${b.baseBranch}\` or \`${b.baseBranch}\` by name, which can be stale here.`;
}
