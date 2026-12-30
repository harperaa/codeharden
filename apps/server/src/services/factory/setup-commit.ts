import { copyFile, realpath, stat, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import { badRequest, conflict } from "../errors";
import type { Exec } from "../exec";
import { inTemporary } from "./setup-borrow";
import { type Located, listed, locate, within } from "./setup-files";
import { git, gitPath, gitPaths, plainGit, readGit } from "./setup-git";
import { refuseFiltered } from "./setup-lfs";
import { refuseKeys, refuseSecretNames } from "./setup-secrets";

/**
 * A project's first commit (`setup-guide.ts`), made as the person: by their git identity, with
 * their settings, the project's and its hooks, as if they had typed it. Nothing goes in that wasn't
 * checked first: that it is the project's own, and that it doesn't look like a secret. A hook can
 * change what is committed, so the commit itself is looked at after it.
 */

/** Git writes every file of a first commit into its store, which takes minutes for a big project. */
const COMMIT_MS = 10 * 60_000;

/**
 * Commit everything that isn't ignored (the first commit), or with `only` just that file, leaving
 * whatever else the person has staged or changed as it is. The commit holds exactly the files and
 * contents that were checked, whatever changes in the folder meanwhile. A commit that a hook
 * refuses leaves what is staged as it was.
 */
export async function commitFiles(
  exec: Exec,
  dir: string,
  opts: { message: string; home: string; only?: string },
): Promise<{ commit: string; files: string[] }> {
  const { isRepo, identity, head } = await readGit(exec, dir);
  if (!isRepo) throw conflict(`${dir} isn't a git repository`, "not_a_repo");
  if (!identity) {
    throw conflict(
      'Git doesn\'t know who you are yet, so it can\'t make a commit. In a terminal, run `git config --global user.name "Your name"` and `git config --global user.email "you@example.com"`, then try again.',
      "git_identity_missing",
    );
  }
  const only = opts.only && gitPath(opts.only);
  const staged = await stagedIn(exec, dir);
  const all = await locate(dir, only ? [only] : await filesToCommit(exec, dir));
  const found = all.filter((file) => file.exists);
  refuseGone(all.filter((file) => !file.exists));
  if (found.length === 0) throw badRequest("There is nothing to commit yet", "nothing_to_commit");
  await refuseOutsiders(dir, found);
  await refuseSecretNames(found, opts.home, "folder");
  await refuseFiltered(exec, dir, found);
  const files = found.map((file) => file.path);

  const { tree, before } = await inTemporary(opts.home, (temp) =>
    treeOf(exec, dir, temp, files, only !== undefined),
  );
  await refuseKeys(exec, dir, tree, "folder", only ? [only] : undefined);
  if ((await stagedIn(exec, dir)).join("\0") !== staged.join("\0")) throw folderChanged();
  const unstage = await stage(exec, dir, { tree, before, staged, only });
  const message = ["commit", "--quiet", "--message", opts.message];
  try {
    await plainGit(exec, dir, only ? [...message, "--only", "--", `:(literal)${only}`] : message, {
      timeoutMs: COMMIT_MS,
    });
  } catch (error) {
    const now = await readGit(exec, dir).catch(() => null);
    if (now?.head === head) await unstage().catch(() => {});
    throw error;
  }
  return lookedAt(exec, dir, { head, tree, files, home: opts.home });
}

/** What the commit really holds. A hook can have added to it, or changed a file. */
async function lookedAt(
  exec: Exec,
  dir: string,
  made: { head: string | null; tree: string; files: string[]; home: string },
): Promise<{ commit: string; files: string[] }> {
  const said = await git(exec, dir, ["rev-parse", "HEAD", "HEAD^{tree}"]);
  const [commit = "", tree = ""] = said.split("\n");
  const names = ["-r", "-z", "--name-only"];
  const files = await gitPaths(
    exec,
    dir,
    made.head
      ? ["diff-tree", ...names, "--no-renames", "--diff-filter=d", made.head, commit]
      : ["ls-tree", ...names, commit],
  );
  if (tree !== made.tree) {
    const checked = new Set(made.files);
    const added = files.filter((file) => !checked.has(file));
    await refuseSecretNames(await locate(dir, added), made.home, "commit");
    await refuseKeys(exec, dir, tree, "commit", made.head ? files : undefined);
  }
  return { commit, files };
}

const folderChanged = () =>
  conflict(
    "The folder changed while it was being checked. Nothing was committed; try again.",
    "folder_changed",
  );

/** Everything in the folder git doesn't ignore, and what is staged. */
async function filesToCommit(exec: Exec, dir: string): Promise<string[]> {
  const list = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  return [...new Set(await gitPaths(exec, dir, list))];
}

const stagedIn = (exec: Exec, dir: string) => gitPaths(exec, dir, ["ls-files", "--stage", "-z"]);

/** Whether a staged file that isn't in the folder belongs in the commit, only the person knows. */
function refuseGone(gone: Located[]): void {
  if (gone.length === 0) return;
  throw conflict(
    `These files are staged, but not in the folder any more: ${listed(gone.map((file) => file.path))}. In a terminal, bring one back with \`git restore <file>\`, or take it out with \`git rm --cached <file>\`, then try again. Nothing was committed.`,
    "staged_gone",
  );
}

/**
 * Refuse what isn't the project's own to commit: another repository in the folder, which git
 * would record as an empty reference, and files reached through a folder link that leads out of
 * the project (a junction, on Windows, which git follows like any folder).
 */
async function refuseOutsiders(dir: string, files: Located[]): Promise<void> {
  const nested = files.filter((file) => file.path.endsWith("/")).map((file) => file.path);
  if (nested.length > 0) {
    throw conflict(
      `The project folder holds other git repositories: ${nested.slice(0, 5).join(", ")}. Their files wouldn't be part of this commit. Move them out, or add them to .gitignore, then try again. Nothing was committed.`,
      "nested_repository",
    );
  }
  const root = await realpath(dir);
  const inside = new Map<string, boolean>();
  for (const { path, folder } of files) {
    if (!inside.has(folder)) inside.set(folder, within(root, folder));
    if (inside.get(folder)) continue;
    const link = path.slice(0, path.lastIndexOf("/"));
    throw conflict(
      `${link} leads out of the project, to ${folder}, so its files aren't the project's to commit. Remove that link, or add it to .gitignore, then try again. Nothing was committed.`,
      "outside_project",
    );
  }
}

/**
 * The git tree of exactly these files as they are now, made beside the project's index, so that a
 * refusal leaves that untouched. It starts from a copy of it, since only the index knows of a file
 * that is staged as executable or as a link where the disk can't say so. `before`: the tree of what
 * is staged. A name git expands to more than itself is refused.
 */
async function treeOf(
  exec: Exec,
  dir: string,
  temp: string,
  files: string[],
  isOnTopOfHead: boolean,
): Promise<{ tree: string; before: string }> {
  const copy = join(temp, "index");
  await copyIndex(
    resolve(dir, (await git(exec, dir, ["rev-parse", "--git-path", "index"])).trim()),
    copy,
  );
  const opts = { env: { GIT_INDEX_FILE: copy }, timeoutMs: COMMIT_MS };
  // The copy is whole: the rest of a split one lies beside the project's.
  const inCopy = async (args: string[], more: { input?: string } = {}) =>
    (await git(exec, dir, ["-c", "core.splitIndex=false", ...args], { ...opts, ...more })).trim();
  const before = isOnTopOfHead ? "" : await inCopy(["write-tree"]);
  if (isOnTopOfHead) await inCopy(["read-tree", "HEAD"]);
  // One named file is added as the person would; the full list holds nothing they ignore, apart
  // from what they staged themselves. Git writes "big" files into one pack instead of a file each,
  // which is many times faster.
  const add = ["-c", "core.bigFileThreshold=1", "--literal-pathspecs", "add"];
  const how = [...(isOnTopOfHead ? [] : ["--force"]), "--pathspec-from-file=-"];
  await inCopy([...add, ...how, "--pathspec-file-nul"], { input: files.join("\0") });
  const tree = await inCopy(["write-tree"]);
  if (!isOnTopOfHead) {
    const checked = new Set(files);
    const names = await gitPaths(exec, dir, ["ls-tree", "-r", "-z", "--name-only", tree]);
    if (names.some((file) => !checked.has(file))) throw folderChanged();
  }
  return { tree, before };
}

async function copyIndex(index: string, copy: string): Promise<void> {
  const its = await stat(index).catch(() => null);
  if (!its) return;
  await copyFile(index, copy);
  // Git takes a file that is older than the index for looked at.
  await utimes(copy, its.atime, its.mtime);
}

/** Stages what was checked; returns how to take that back. */
async function stage(
  exec: Exec,
  dir: string,
  what: { tree: string; before: string; staged: string[]; only: string | undefined },
): Promise<() => Promise<unknown>> {
  const { tree, before, staged, only } = what;
  if (only) {
    // Git commits a file by its name only once it knows of it.
    if (staged.some((entry) => entry.endsWith(`\t${only}`))) return async () => {};
    await git(exec, dir, ["--literal-pathspecs", "add", "--intent-to-add", "--", only]);
    return () => git(exec, dir, ["update-index", "--force-remove", "--", only]);
  }
  await git(exec, dir, ["read-tree", tree], { timeoutMs: COMMIT_MS });
  return () => git(exec, dir, ["read-tree", staged.length > 0 ? before : "--empty"]);
}
