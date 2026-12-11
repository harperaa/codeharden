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

/** The most files `readFilesAtCommit` names at once (they go on the command line as pathspecs). */
const MAX_NAMED_FILES = 16;

/** The most migrations a commit may have for them to be read; past it, they can't be told. */
export const MAX_MIGRATIONS = 2_000;

/** One entry of `ls-tree -z`: its type, object id and path. */
function treeEntries(stdout: string): Array<{ type: string; oid: string; path: string }> {
  const entries: Array<{ type: string; oid: string; path: string }> = [];
  for (const entry of stdout.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [, type, oid] = entry.slice(0, tab).split(" ");
    if (type && oid && OID.test(oid)) entries.push({ type, oid, path: entry.slice(tab + 1) });
  }
  return entries;
}

/**
 * `cat-file --batch` output for `ids`, in that order: each object's text by its id, or null when
 * the output isn't exactly one blob per id (a missing one, another type, a size that doesn't fit).
 * `stdout` is the output byte for byte (read as `latin1`), so the sizes git gives are counted in
 * bytes; each file's text is then decoded as UTF-8, as the migrator reads it, so a file that isn't
 * valid UTF-8 is read as it would be there, not refused.
 */
export function parseBatch(stdout: string, ids: readonly string[]): Map<string, string> | null {
  const bytes = Buffer.from(stdout, "latin1");
  const texts = new Map<string, string>();
  let at = 0;
  for (const id of ids) {
    const newline = bytes.indexOf(0x0a, at);
    if (newline < 0) return null;
    const header = /^([0-9a-f]{40}) blob (\d+)$/.exec(bytes.subarray(at, newline).toString("utf8"));
    if (!header || header[1] !== id) return null;
    const start = newline + 1;
    const end = start + Number(header[2]);
    if (end >= bytes.length || bytes[end] !== 0x0a) return null;
    texts.set(id, bytes.subarray(start, end).toString("utf8"));
    at = end + 1;
  }
  return at === bytes.length ? texts : null;
}

/**
 * The contents of the blobs `oids` (duplicates read once), by id, or null when any couldn't be
 * read. The check's repository holds commits and trees only, so they are fetched from the remote
 * `src` (the session's worktree) by their ids in one call and read in one `cat-file --batch`, the
 * ids on standard input, never on the command line. Git never fetches a missing object by itself
 * here (`GIT_NO_LAZY_FETCH`), so an object the source lacks is a failure, not a fetch that starts
 * another.
 */
export async function readBlobs(
  git: GitRun,
  oids: readonly string[],
): Promise<Map<string, string> | null> {
  const ids = [...new Set(oids)];
  if (ids.length === 0) return new Map();
  if (!ids.every((id) => OID.test(id))) return null;
  const list = `${ids.join("\n")}\n`;
  const fetched = await git(
    ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--stdin", "src"],
    undefined,
    list,
  );
  if (fetched.code !== 0) return null;
  const batch = await git(["cat-file", "--batch"], undefined, list, true);
  return batch.code === 0 ? parseBatch(batch.stdout, ids) : null;
}

/**
 * The text of each of `paths` at `sha` (null for one that isn't there), or null when they couldn't
 * be read. For a few named files only (`MAX_NAMED_FILES`); the contents come through `readBlobs`.
 */
export async function readFilesAtCommit(
  git: GitRun,
  sha: string,
  paths: string[],
): Promise<Map<string, string | null> | null> {
  if (!SHA.test(sha) || paths.length > MAX_NAMED_FILES) return null;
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
  const blobs = treeEntries(listed.stdout).filter((e) => e.type === "blob" && found.has(e.path));
  const texts = await readBlobs(
    git,
    blobs.map((b) => b.oid),
  );
  if (!texts) return null;
  for (const blob of blobs) found.set(blob.path, texts.get(blob.oid) ?? null);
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
 * changed under the same name doesn't pass for the one your database had. Listed with their ids
 * in one `ls-tree`, read in one `readBlobs` (each id once); null when they can't be read or there
 * are more than `MAX_MIGRATIONS`.
 */
export async function migrationsAtCommit(
  git: GitRun,
  sha: string,
): Promise<MigrationEntry[] | null> {
  if (!SHA.test(sha)) return null;
  const res = await git([
    "ls-tree",
    "-r",
    "-z",
    "--full-tree",
    "--end-of-options",
    sha,
    "--",
    "apps/server/drizzle",
  ]);
  if (res.code !== 0) return null;
  const found = new Map<string, string>();
  for (const entry of treeEntries(res.stdout)) {
    const name = /^apps\/server\/drizzle\/([^/]+)\/migration\.sql$/.exec(entry.path)?.[1];
    if (name && entry.type === "blob") found.set(name, entry.oid);
  }
  if (found.size > MAX_MIGRATIONS) return null;
  const texts = await readBlobs(git, [...found.values()]);
  if (!texts) return null;
  const entries: MigrationEntry[] = [];
  for (const name of [...found.keys()].sort()) {
    const text = texts.get(found.get(name) ?? "");
    if (text === undefined) return null;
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
