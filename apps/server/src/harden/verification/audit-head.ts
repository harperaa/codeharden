import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "../../services/exec";

const GIT_TIMEOUT_MS = 120_000;
const FULL_SHA = /^[0-9a-f]{40}$/;

/** Why a git step failed, in a few words: timed out, or git's own first line. */
function why(step: string, res: ExecResult): string {
  if (res.code === null) return `${step} timed out or couldn't run`;
  const line = res.stderr.trim().split("\n")[0]?.slice(0, 200);
  return `${step} failed (${res.code})${line ? `: ${line}` : ""}`;
}

/**
 * The audit on exactly one head (`docs/codeharden-verification-mode.md`, "The audit"): a
 * detached checkout of that commit, made for the audit in a temp folder and removed after it.
 * Never a session's working tree: uncommitted changes there aren't the head's, and the audit
 * must not judge dependencies the head doesn't have. The commit is fetched by its id when the
 * repository doesn't have it yet; when it can't be had, the checkout fails, or the checkout isn't
 * that commit, the audit is skipped with that reason (a missing commit is said only when git
 * can't find it). The checkout's registration is removed with git, and pruned when that fails.
 */
export async function auditHead(
  exec: Exec,
  repoPath: string,
  sha: string,
  audit: (cwd: string) => Promise<{ ok: boolean; detail: string }>,
): Promise<{ ok: boolean; detail: string } | { skipped: string }> {
  if (!FULL_SHA.test(sha)) return { skipped: "the head isn't a full commit id" };
  const git = (args: string[], cwd = repoPath) =>
    exec("git", args, { cwd, timeoutMs: GIT_TIMEOUT_MS });
  const dir = await mkdtemp(join(tmpdir(), "harden-verify-audit-"));
  let added = false;
  try {
    const has = await git(["cat-file", "-e", `${sha}^{commit}`]);
    if (has.code !== 0) {
      const fetched = await git(["fetch", "--quiet", "--no-tags", "origin", sha]);
      const now = await git(["cat-file", "-e", `${sha}^{commit}`]);
      if (now.code !== 0) {
        return {
          skipped: `the head's commit isn't in this computer's copy of the repository (${why("git fetch", fetched)})`,
        };
      }
    }
    const made = await git(["worktree", "add", "--detach", dir, sha]);
    if (made.code !== 0) {
      return {
        skipped: `the audit's checkout of the head couldn't be made (${why("git worktree add", made)})`,
      };
    }
    added = true;
    const head = await git(["rev-parse", "HEAD"], dir);
    if (head.code !== 0 || head.stdout.trim() !== sha) {
      return { skipped: "the audit's checkout isn't the head's commit" };
    }
    return await audit(dir);
  } finally {
    const removed = added
      ? await git(["worktree", "remove", "--force", dir]).catch(() => null)
      : null;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    // Git didn't remove it (a failure or a timeout resolves, it doesn't throw): with the folder
    // gone, `prune` drops the registration git still holds.
    if (added && removed?.code !== 0) await git(["worktree", "prune"]).catch(() => undefined);
  }
}
