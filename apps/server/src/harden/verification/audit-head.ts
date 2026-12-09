import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "../../services/exec";

const GIT_TIMEOUT_MS = 120_000;
const FULL_SHA = /^[0-9a-f]{40}$/;

/**
 * The audit on exactly one head (`docs/codeharden-verification-mode.md`, "The audit"): a
 * detached checkout of that commit, made for the audit in a temp folder and removed after it.
 * Never a session's working tree: uncommitted changes there aren't the head's, and the audit
 * must not judge dependencies the head doesn't have. The commit is fetched by its id when the
 * repository doesn't have it yet; when it can't be had, or the checkout isn't that commit, the
 * audit is skipped with the reason.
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
    if (has.code !== 0) await git(["fetch", "--quiet", "--no-tags", "origin", sha]);
    const made = await git(["worktree", "add", "--detach", dir, sha]);
    if (made.code !== 0) {
      return { skipped: "the head's commit isn't in this computer's copy of the repository" };
    }
    added = true;
    const head = await git(["rev-parse", "HEAD"], dir);
    if (head.code !== 0 || head.stdout.trim() !== sha) {
      return { skipped: "the audit's checkout isn't the head's commit" };
    }
    return await audit(dir);
  } finally {
    if (added) await git(["worktree", "remove", "--force", dir]).catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
