import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_PROD_PREVIEW_MARKER,
  HARDEN_PROD_PREVIEW_MARKER_FILE,
  HARDEN_WORKSPACE_PACKAGE,
} from "@codeden/contracts";
import type { Exec } from "../../services/exec";

/**
 * What a preview builds is one commit, the one the dialog showed (`docs/codeharden-prod-preview.md`,
 * "What it runs"): never the worktree as it is, which the session's agent can change at any time.
 * The facts the plan checks are read from that commit, and the build folder is a clone checked
 * out at it.
 */

const NO_HOOKS = ["-c", "core.hooksPath=/dev/null"];
const SHA = /^[0-9a-f]{40}$/;

/** A file's text at `sha`, or null when it isn't there. */
export async function readAtCommit(
  exec: Exec,
  repo: string,
  sha: string,
  path: string,
): Promise<string | null> {
  if (!SHA.test(sha)) return null;
  const res = await exec("git", [...NO_HOOKS, "-C", repo, "show", `${sha}:${path}`], {
    timeoutMs: 30_000,
  });
  return res.code === 0 ? res.stdout : null;
}

/** The commit is a checkout of this app's workspace, with the CLI and the protocol marker. */
export async function commitRefusal(exec: Exec, repo: string, sha: string): Promise<string | null> {
  const pkg = await readAtCommit(exec, repo, sha, "package.json");
  let name: unknown;
  try {
    name = pkg ? (JSON.parse(pkg) as { name?: unknown }).name : undefined;
  } catch {
    name = undefined;
  }
  const cli = await readAtCommit(exec, repo, sha, "apps/cli/package.json");
  if (name !== HARDEN_WORKSPACE_PACKAGE || cli === null) {
    return "This commit isn't a checkout of this app's own repository, so there is no app to build.";
  }
  const marker = await readAtCommit(exec, repo, sha, HARDEN_PROD_PREVIEW_MARKER_FILE);
  if (!marker?.includes(HARDEN_PROD_PREVIEW_MARKER)) {
    return "This commit was made before this version of Prod preview, so its build couldn't be told to keep away from your stored credentials or your GitHub work. Update the branch from the base branch first.";
  }
  return symlinkRefusal(exec, repo, sha);
}

/** Git's mode for a symbolic link in a tree. */
const SYMLINK_MODE = "120000";

/**
 * A commit with a symbolic link is refused: checked out, a link points wherever it was committed
 * to point (the session's worktree, your home), so what is built could change after you approved
 * it, or read outside the build folder. This app's repository has none.
 */
export async function symlinkRefusal(
  exec: Exec,
  repo: string,
  sha: string,
): Promise<string | null> {
  if (!SHA.test(sha)) return "The commit couldn't be read.";
  const res = await exec("git", [...NO_HOOKS, "-C", repo, "ls-tree", "-r", "-z", sha], {
    timeoutMs: 30_000,
  });
  if (res.code !== 0) return "The commit's files couldn't be listed.";
  const links = res.stdout
    .split("\0")
    .filter((entry) => entry.startsWith(`${SYMLINK_MODE} `))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
  if (links.length === 0) return null;
  const shown = links.slice(0, 3).join(", ");
  return `This commit has symbolic links (${shown}${links.length > 3 ? ", …" : ""}), which could point outside the build folder, so it isn't built.`;
}

/** A migration as Drizzle records it: its folder's name and the SHA-256 of its SQL text. */
export interface MigrationEntry {
  name: string;
  hash: string;
}

/**
 * The migrations at `sha` (`apps/server/drizzle/<name>/migration.sql`), sorted by name, each with
 * the hash Drizzle records when it applies one (the SHA-256 of the file's text), so a migration
 * changed under the same name doesn't pass for the one your database had.
 */
export async function migrationsAtCommit(
  exec: Exec,
  repo: string,
  sha: string,
): Promise<MigrationEntry[] | null> {
  if (!SHA.test(sha)) return null;
  const res = await exec(
    "git",
    [...NO_HOOKS, "-C", repo, "ls-tree", "-r", "--name-only", sha, "--", "apps/server/drizzle"],
    { timeoutMs: 30_000 },
  );
  if (res.code !== 0) return null;
  const names = res.stdout
    .split("\n")
    .map((line) => /^apps\/server\/drizzle\/([^/]+)\/migration\.sql$/.exec(line.trim())?.[1])
    .filter((n): n is string => Boolean(n));
  const entries: MigrationEntry[] = [];
  for (const name of [...new Set(names)].sort()) {
    const text = await readAtCommit(exec, repo, sha, `apps/server/drizzle/${name}/migration.sql`);
    if (text === null) return null;
    entries.push({ name, hash: migrationHash(text) });
  }
  return entries;
}

/** The hash Drizzle's migrator records for a migration's SQL text. */
export function migrationHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Check `sha` out into `dest` (a new folder): git's local clone of the session's repository (its
 * object files are hard links to the repository's, which git never changes in place; no
 * `alternates` link back to the repository's object store), checked out detached at exactly that
 * commit, with `origin` set to the project's own remote (the build reads it) or removed. Throws
 * with the reason.
 */
export async function exportCommit(
  exec: Exec,
  repo: string,
  sha: string,
  dest: string,
): Promise<void> {
  if (!SHA.test(sha)) throw new Error("not a commit id");
  const run = async (args: string[], what: string) => {
    const res = await exec("git", [...NO_HOOKS, ...args], { timeoutMs: 5 * 60_000 });
    if (res.code !== 0)
      throw new Error(`${what}: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
    return res.stdout.trim();
  };
  await run(["clone", "--quiet", "--no-checkout", "--", repo, dest], "git clone");
  // A repository that borrows objects from another passes the borrowing on: copy them in.
  if (existsSync(join(dest, ".git", "objects", "info", "alternates"))) {
    await run(["-C", dest, "repack", "-a", "-d", "-q"], "git repack");
    rmSync(join(dest, ".git", "objects", "info", "alternates"), { force: true });
  }
  const links = await symlinkRefusal(exec, dest, sha);
  if (links) throw new Error(links);
  // And should one get past that, it is written as a plain file holding its target's name.
  await run(
    ["-C", dest, "-c", "core.symlinks=false", "checkout", "--quiet", "--detach", sha],
    "git checkout",
  );
  const head = await run(["-C", dest, "rev-parse", "HEAD"], "git rev-parse");
  if (head !== sha) throw new Error(`the checkout is at ${head}, not ${sha}`);
  const origin = await exec("git", ["-C", repo, "remote", "get-url", "origin"], {
    timeoutMs: 15_000,
  });
  const url = origin.code === 0 ? origin.stdout.trim() : "";
  if (url) await run(["-C", dest, "remote", "set-url", "origin", url], "git remote set-url");
  else await run(["-C", dest, "remote", "remove", "origin"], "git remote remove");
}
