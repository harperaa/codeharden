import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import {
  HARDEN_PROD_PREVIEW_MARKER,
  HARDEN_PROD_PREVIEW_MARKER_FILE,
  HARDEN_WORKSPACE_PACKAGE,
} from "@codeden/contracts";
import { addSource, type GitRun } from "./isolated-git";

/**
 * What a preview builds is one commit, the one the dialog showed (`docs/codeharden-prod-preview.md`,
 * "What it runs"): never the worktree as it is, which the session's agent can change at any time.
 * The facts the plan checks are read from that commit in the check's own repository, and the
 * build folder is a repository the server makes and fills with exactly that commit
 * (`./isolated-git`): no git call here runs in, or reads settings from, the worktree's repository.
 */

const SHA = /^[0-9a-f]{40}$/;

/** A file's text at `sha`, or null when it isn't there. */
export async function readAtCommit(git: GitRun, sha: string, path: string): Promise<string | null> {
  if (!SHA.test(sha)) return null;
  const res = await git(["show", `${sha}:${path}`], 60_000);
  return res.code === 0 ? res.stdout : null;
}

/** The commit is a checkout of this app's workspace, with the CLI and the protocol marker. */
export async function commitRefusal(git: GitRun, sha: string): Promise<string | null> {
  const pkg = await readAtCommit(git, sha, "package.json");
  let name: unknown;
  try {
    name = pkg ? (JSON.parse(pkg) as { name?: unknown }).name : undefined;
  } catch {
    name = undefined;
  }
  const cli = await readAtCommit(git, sha, "apps/cli/package.json");
  if (name !== HARDEN_WORKSPACE_PACKAGE || cli === null) {
    return "This commit isn't a checkout of this app's own repository, so there is no app to build.";
  }
  const marker = await readAtCommit(git, sha, HARDEN_PROD_PREVIEW_MARKER_FILE);
  if (!marker?.includes(HARDEN_PROD_PREVIEW_MARKER)) {
    return "This commit was made before this version of Prod preview, so its build couldn't be told to keep away from your stored credentials or your GitHub work. Update the branch from the base branch first.";
  }
  return symlinkRefusal(git, sha);
}

/** Git's mode for a symbolic link in a tree. */
const SYMLINK_MODE = "120000";

/**
 * A commit with a symbolic link is refused: checked out, a link points wherever it was committed
 * to point (the session's worktree, your home), so what is built could change after you approved
 * it, or read outside the build folder. This app's repository has none.
 */
export async function symlinkRefusal(git: GitRun, sha: string): Promise<string | null> {
  if (!SHA.test(sha)) return "The commit couldn't be read.";
  const res = await git(["ls-tree", "-r", "-z", sha]);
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
  git: GitRun,
  sha: string,
): Promise<MigrationEntry[] | null> {
  if (!SHA.test(sha)) return null;
  const res = await git(["ls-tree", "-r", "--name-only", sha, "--", "apps/server/drizzle"]);
  if (res.code !== 0) return null;
  const names = res.stdout
    .split("\n")
    .map((line) => /^apps\/server\/drizzle\/([^/]+)\/migration\.sql$/.exec(line.trim())?.[1])
    .filter((n): n is string => Boolean(n));
  const entries: MigrationEntry[] = [];
  for (const name of [...new Set(names)].sort()) {
    const text = await readAtCommit(git, sha, `apps/server/drizzle/${name}/migration.sql`);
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
 * Fill `dest` (a new folder) with exactly `sha`: a repository the server makes there, the commit
 * fetched from the session's worktree by its id (one commit deep; git checks every object it
 * receives against its id, and nothing is shared with the worktree's object store), checked out
 * detached with links written as plain files, and `origin` set to the project's recorded address
 * (the build reads it) or none. `git` runs in `dest`, isolated (`IsolatedGit.in`). Throws with
 * the reason.
 */
export async function exportCommit(
  git: GitRun,
  worktree: string,
  sha: string,
  dest: string,
  originUrl: string | null,
): Promise<void> {
  if (!SHA.test(sha)) throw new Error("not a commit id");
  const run = async (args: string[], what: string) => {
    const res = await git(args, 10 * 60_000);
    if (res.code !== 0)
      throw new Error(`${what}: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
    return res.stdout.trim();
  };
  mkdirSync(dest, { recursive: true });
  await run(["init", "-q"], "git init");
  if (!(await addSource(git, worktree))) throw new Error("git remote add: refused");
  await run(
    ["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "src", sha],
    "git fetch",
  );
  const links = await symlinkRefusal(git, sha);
  if (links) throw new Error(links);
  // And should one get past that, it is written as a plain file holding its target's name.
  await run(["-c", "core.symlinks=false", "checkout", "--quiet", "--detach", sha], "git checkout");
  const head = await run(["rev-parse", "HEAD"], "git rev-parse");
  if (head !== sha) throw new Error(`the checkout is at ${head}, not ${sha}`);
  // Everything the checkout needs is here now; the worktree is no longer a source.
  await run(["remote", "remove", "src"], "git remote remove");
  await git(["config", "--unset", "extensions.partialClone"]);
  if (originUrl) await run(["remote", "add", "origin", "--", originUrl], "git remote add");
}
