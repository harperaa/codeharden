import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "../../services/exec";
import { clashGroup } from "../../services/factory/fast-merge";

const GIT_TIMEOUT_MS = 120_000;
const FULL_SHA = /^[0-9a-f]{40}$/;

/** Why a git step failed, in a few words: timed out, or git's own first line. */
function why(step: string, res: ExecResult): string {
  if (res.code === null) return `${step} timed out or couldn't run`;
  const line = res.stderr.trim().split("\n")[0]?.slice(0, 200);
  return `${step} failed (${res.code})${line ? `: ${line}` : ""}`;
}

/** Most bytes of `git ls-tree` read for the dependency files; a longer listing is unknown. */
const LS_TREE_MAX = 64 * 1024 * 1024;

/** A dependency file at a head and its blob id (audit reuse's input, phase 4b). */
export interface DependencyBlob {
  path: string;
  blob: string;
}

/**
 * Install settings and lockfiles the audit's input key reads at any depth, beside the
 * `dependencies` clash group (which reads some of them at the root only): a workspace package's
 * own `.npmrc`, the other package managers' settings and hooks, and lockfiles not named `*.lock`.
 */
const AUDIT_INPUT_NAMES = new Set([
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".pnpmfile.cjs",
  ".pnpmfile.mjs",
  "bunfig.toml",
  "pnpm-workspace.yaml",
  "go.sum",
  "gradle.lockfile",
  "packages.lock.json",
]);

/**
 * Whether a file at the head is an input of the audit's key: the `dependencies` clash group
 * (lockfiles, manifests with `packageManager`, install settings), the names above at any depth,
 * and patched dependencies (`patches/`, `.yarn/patches/`), which change what is installed.
 */
export function isAuditInput(path: string): boolean {
  if (clashGroup(path) === "dependencies") return true;
  const parts = path.replace(/\\/g, "/").split("/");
  const name = (parts.at(-1) ?? "").toLowerCase();
  return AUDIT_INPUT_NAMES.has(name) || parts.slice(0, -1).includes("patches");
}

/**
 * The head's audit inputs (`isAuditInput`) and their blob ids, read with `git ls-tree` from the
 * repository on this computer. Null when the commit isn't here (nothing is fetched for this: the
 * audit fetches it), the listing can't be read whole, or an input is a link (its blob is the
 * link's target, not the file the install reads), so the key is unknown and nothing is reused.
 */
export async function dependencyBlobs(
  exec: Exec,
  repoPath: string,
  sha: string,
): Promise<DependencyBlob[] | null> {
  if (!FULL_SHA.test(sha)) return null;
  const res = await exec("git", ["ls-tree", "-r", "-z", "--full-tree", sha], {
    cwd: repoPath,
    timeoutMs: GIT_TIMEOUT_MS,
    maxOutput: LS_TREE_MAX,
  });
  if (res.code !== 0 || res.stdout.length >= LS_TREE_MAX) return null;
  const out: DependencyBlob[] = [];
  for (const entry of res.stdout.split("\0")) {
    // `<mode> <type> <object>\t<path>`; a submodule isn't a dependency file of this repository.
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, blob] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (type !== "blob" || !blob || !isAuditInput(path)) continue;
    // A linked input's blob is only where it points: the key would miss a change to the target.
    if (mode === "120000") return null;
    out.push({ path, blob });
  }
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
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
