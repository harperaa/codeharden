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
 * (`./isolated-git`): no git call here runs in the worktree's repository (the `upload-pack` that
 * sends objects from it reads its settings; the app's own win where they matter).
 */

const SHA = /^[0-9a-f]{40}$/;

const OID = /^[0-9a-f]{40}$/;

/**
 * The text of each of `paths` at `sha` (null for one that isn't there), or null when they couldn't
 * be read. The check's repository holds commits and trees only, so the files' contents are fetched
 * from the remote `src` (the session's worktree) by their ids, named one by one: git never fetches
 * a missing object by itself here (`GIT_NO_LAZY_FETCH`), so an object the source lacks is a
 * failure, not a fetch that starts another.
 */
export async function readFilesAtCommit(
  git: GitRun,
  sha: string,
  paths: string[],
): Promise<Map<string, string | null> | null> {
  if (!SHA.test(sha)) return null;
  const found = new Map<string, string | null>(paths.map((p) => [p, null]));
  if (paths.length === 0) return found;
  const listed = await git([
    "ls-tree",
    "-z",
    "--full-tree",
    "--end-of-options",
    sha,
    "--",
    ...paths.map((p) => `:(literal)${p}`),
  ]);
  if (listed.code !== 0) return null;
  const blobs: Array<{ path: string; oid: string }> = [];
  for (const entry of listed.stdout.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [, type, oid] = entry.slice(0, tab).split(" ");
    const path = entry.slice(tab + 1);
    if (type === "blob" && oid && OID.test(oid) && found.has(path)) blobs.push({ path, oid });
  }
  if (blobs.length === 0) return found;
  const fetched = await git([
    "fetch",
    "--quiet",
    "--no-tags",
    "--no-write-fetch-head",
    "src",
    ...new Set(blobs.map((b) => b.oid)),
  ]);
  if (fetched.code !== 0) return null;
  for (const blob of blobs) {
    const text = await git(["cat-file", "blob", blob.oid]);
    if (text.code !== 0) return null;
    found.set(blob.path, text.stdout);
  }
  return found;
}

/** The commit is a checkout of this app's workspace, with the CLI and the protocol marker. */
export async function commitRefusal(git: GitRun, sha: string): Promise<string | null> {
  const files = await readFilesAtCommit(git, sha, [
    "package.json",
    "apps/cli/package.json",
    HARDEN_PROD_PREVIEW_MARKER_FILE,
  ]);
  if (!files) return "The commit's files couldn't be read, so it isn't built.";
  const pkg = files.get("package.json") ?? null;
  let name: unknown;
  try {
    name = pkg ? (JSON.parse(pkg) as { name?: unknown }).name : undefined;
  } catch {
    name = undefined;
  }
  const cli = files.get("apps/cli/package.json") ?? null;
  if (name !== HARDEN_WORKSPACE_PACKAGE || cli === null) {
    return "This commit isn't a checkout of this app's own repository, so there is no app to build.";
  }
  const marker = files.get(HARDEN_PROD_PREVIEW_MARKER_FILE) ?? null;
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
  const sorted = [...new Set(names)].sort();
  const path = (name: string) => `apps/server/drizzle/${name}/migration.sql`;
  const files = await readFilesAtCommit(git, sha, sorted.map(path));
  if (!files) return null;
  const entries: MigrationEntry[] = [];
  for (const name of sorted) {
    const text = files.get(path(name)) ?? null;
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
 * How long one git command filling the build folder may take: a fetch of one commit, with its
 * files, from a folder on this computer.
 */
export const EXPORT_TIMEOUT_MS = 2 * 60_000;

/**
 * Fill `dest` (a new folder) with exactly `sha`: a repository the server makes there, the commit
 * fetched from the session's worktree by its id, one commit deep with all its files (git checks
 * every object it receives against its id, nothing is shared with the worktree's object store,
 * and nothing is fetched later: the checkout has every file it needs, and git never fetches a
 * missing object by itself here), checked out detached with links written as plain files, and
 * `origin` set to the project's recorded address (the build reads it) or none. `git` runs in
 * `dest`, isolated (`IsolatedGit.in`), each command for at most `EXPORT_TIMEOUT_MS`. Throws with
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
    const res = await git(args, EXPORT_TIMEOUT_MS);
    if (res.code !== 0)
      throw new Error(`${what}: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
    return res.stdout.trim();
  };
  mkdirSync(dest, { recursive: true });
  await run(["init", "-q"], "git init");
  if (!(await addSource(git, worktree))) throw new Error("git remote add: refused");
  await run(["fetch", "--quiet", "--no-tags", "--depth=1", "src", sha], "git fetch");
  const links = await symlinkRefusal(git, sha);
  if (links) throw new Error(links);
  // And should one get past that, it is written as a plain file holding its target's name.
  await run(["-c", "core.symlinks=false", "checkout", "--quiet", "--detach", sha], "git checkout");
  const head = await run(["rev-parse", "HEAD"], "git rev-parse");
  if (head !== sha) throw new Error(`the checkout is at ${head}, not ${sha}`);
  // Everything the checkout needs is here now; the worktree is no longer a source.
  await run(["remote", "remove", "src"], "git remote remove");
  if (originUrl) await run(["remote", "add", "origin", "--", originUrl], "git remote add");
}
