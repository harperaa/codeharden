import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  HARDEN_HOME_DIRNAME,
  ProdPreviewHomeMode,
  UPSTREAM_HOME_DIRNAME,
} from "@codeden/contracts";
import { z } from "zod";
import { writeJsonFile } from "../../json-file";
import { isRealFolder, readPlainFile, readPlainJson } from "../../services/harden/plain-file";

/**
 * Where prod previews keep their homes (`docs/codeharden-prod-preview.md`, "Homes"): in a folder
 * of their own inside the app's home, `<home>/harden-prod-previews/<session>`. Inside the home,
 * the approval guard asks before any agent of the app reads or writes there, at every permission
 * level, so a preview's install token, runner lock, build folder and clones are guarded like the
 * app's own files. A preview's home is never the app's home itself, nor a folder the app uses.
 */

/** The folder name of the previews' root inside the app's home. */
export const PROD_PREVIEW_ROOT_DIR = "harden-prod-previews";

/** `<app home>/harden-prod-previews`: the folder of every prod preview's home. */
export function prodPreviewRoot(appHome: string): string {
  return join(resolve(appHome), PROD_PREVIEW_ROOT_DIR);
}

/**
 * Why the previews' root can't be used, or null when it is a folder (or isn't there yet, and is
 * made as one): something else in its place, a link above all, would send every preview's home,
 * build folder and removal wherever it points.
 */
export function previewRootRefusal(appHome: string): string | null {
  const root = prodPreviewRoot(appHome);
  try {
    const found = lstatSync(root);
    if (found.isSymbolicLink() || !found.isDirectory()) {
      return `${root} isn't a folder the app made (a link or a file is in its place), so no preview uses it. Remove it to use Prod preview.`;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return `${root} couldn't be read.`;
  }
  return null;
}

/** A session's preview home: `<root>/<session id>`. */
export function prodPreviewHome(appHome: string, sessionId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error("not a session id");
  return join(prodPreviewRoot(appHome), sessionId);
}

/** The path as the file system names it: links followed, up to the first part that exists. */
function realPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(realPath(parent), basename(absolute));
  }
}

function comparable(path: string, platform: NodeJS.Platform): string {
  const real = realPath(path);
  return platform === "darwin" || platform === "win32" ? real.toLowerCase() : real;
}

/**
 * Why `home` (a preview's folder) may not be used, or null when it may: it must be a folder
 * directly in the previews' root inside the app's home (links followed), and never be, or hold,
 * a real home (the app's, the installed app's default one, or upstream's).
 */
export function prodPreviewHomeRefusal(opts: {
  home: string;
  appHome: string;
  userHome?: string;
  platform?: NodeJS.Platform;
}): string | null {
  const platform = opts.platform ?? process.platform;
  const userHome = opts.userHome ?? homedir();
  const rootRefusal = previewRootRefusal(opts.appHome);
  if (rootRefusal) return rootRefusal;
  const home = comparable(opts.home, platform);
  const root = comparable(prodPreviewRoot(opts.appHome), platform);
  if (dirname(home) !== root || !/^[a-z0-9_-]+$/i.test(basename(home))) {
    return `The preview's home ${resolve(opts.home)} isn't a folder of the previews' own (${prodPreviewRoot(opts.appHome)}).`;
  }
  for (const dir of [
    opts.appHome,
    join(userHome, HARDEN_HOME_DIRNAME),
    join(userHome, UPSTREAM_HOME_DIRNAME),
  ]) {
    const real = comparable(dir, platform);
    if (home === real || real.startsWith(`${home}${sep}`)) {
      return `The preview's home ${resolve(opts.home)} is, or holds, the real home ${dir}.`;
    }
  }
  return null;
}

/** What the service writes beside a preview's home: how it was made. */
const HomeNote = z.object({ mode: ProdPreviewHomeMode, credentials: z.boolean(), at: z.string() });
export type HomeNote = z.infer<typeof HomeNote>;

const NOTE = "prod-preview.json";

/** The preview's data folder inside its folder: `<root>/<session>/home`. */
export function dataDir(previewDir: string): string {
  return join(previewDir, "home");
}

/**
 * Where the approved commit is checked out and built: `<root>/<session>/build`, inside the app's
 * home (so guarded), never the session's worktree. Made again for every start.
 */
export function buildDir(previewDir: string): string {
  return join(previewDir, "build");
}

/**
 * A folder being removed is first moved aside, in the same parent, under a name starting with
 * this. The move is one rename, so the folder is gone from its own path at once and nothing ever
 * sees it half removed there; what was moved aside is then deleted without holding up the server
 * (`fs.promises.rm`; a build folder holds `node_modules`). One left by a crash is deleted by the
 * next sweep (`removeLeftAside`).
 */
export const REMOVING_PREFIX = ".removing-";

/** Move `dir` aside and delete it there. Nothing to do when it isn't there. */
async function removeAside(dir: string): Promise<void> {
  const aside = join(
    dirname(dir),
    `${REMOVING_PREFIX}${basename(dir)}-${randomBytes(6).toString("hex")}`,
  );
  try {
    renameSync(dir, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  // Links inside it are removed, never followed.
  await rm(aside, { recursive: true, force: true });
}

/**
 * Delete what an earlier removal moved aside in `parent` and couldn't finish (the app stopped).
 * Only entries named `REMOVING_PREFIX…`; a link among them is removed itself, never followed. One
 * that can't be deleted (permissions, a busy file) is logged and left for the next sweep; the
 * others are still deleted. Resolves with how many were.
 */
export async function removeLeftAside(
  parent: string,
  log?: (message: string) => void,
): Promise<number> {
  let names: string[];
  try {
    names = (await readdir(parent)).filter((name) => name.startsWith(REMOVING_PREFIX));
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    try {
      await rm(join(parent, name), { recursive: true, force: true });
      removed++;
    } catch (error) {
      log?.(`prod preview: ${join(parent, name)} couldn't be removed: ${String(error)}`);
    }
  }
  return removed;
}

/** Remove the build folder of `previewDir` (a kept home keeps its data, never its build). */
export async function removeBuild(previewDir: string): Promise<void> {
  const dir = buildDir(previewDir);
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error(`Not a folder: ${dir}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await removeAside(dir);
}

/** How the home in `previewDir` was made, or null when there is none to reuse. */
export function readHomeNote(previewDir: string): HomeNote | null {
  // A home is offered only when it is a folder (a link in its place isn't one).
  if (!isRealFolder(dataDir(previewDir))) return null;
  const parsed = HomeNote.safeParse(readPlainJson(join(previewDir, NOTE), PREVIEW_FILE_MAX_BYTES));
  return parsed.success ? parsed.data : null;
}

/** Make a new, empty preview folder (an old one is removed first) and note how it is filled. */
export async function freshHome(previewDir: string, note: HomeNote): Promise<string> {
  await removeHome(previewDir);
  const data = dataDir(previewDir);
  // The root, when it is made here, is made a folder of the app's alone too.
  mkdirSync(data, { recursive: true, mode: 0o700 });
  writeJsonFile(join(previewDir, NOTE), note, 0o600);
  return data;
}

/** Note again how a kept home is used now. */
export function noteHome(previewDir: string, note: HomeNote): void {
  writeJsonFile(join(previewDir, NOTE), note, 0o600);
}

/**
 * Remove a preview's folder. Only a folder directly in the root, named like a session id, and
 * not a link: anything else is left alone. Links inside it are removed, never followed. It is
 * gone from its path when the checks have passed (`removeAside`), and deleted by the time this
 * resolves.
 */
export async function removeHome(previewDir: string): Promise<void> {
  const name = basename(previewDir);
  if (!/^[A-Za-z0-9_-]+$/.test(name) || basename(dirname(previewDir)) !== PROD_PREVIEW_ROOT_DIR) {
    throw new Error(`Not a prod preview's folder: ${previewDir}`);
  }
  const rootRefusal = previewRootRefusal(dirname(dirname(previewDir)));
  if (rootRefusal) throw new Error(rootRefusal);
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(previewDir);
  } catch {
    return;
  }
  if (!stat.isDirectory()) throw new Error(`Not a folder: ${previewDir}`);
  await removeAside(previewDir);
}

/** The live pid a home's lock file names (`server.json`, `runner/runner.json`), or null. */
export function livePid(file: string, alive: (pid: number) => boolean): number | null {
  // Written by the built branch's code: read only as a small plain file.
  const lock = readPlainJson(file, PREVIEW_FILE_MAX_BYTES) as { pid?: unknown } | null;
  const pid = lock?.pid;
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : null;
}

/**
 * The most of one of a preview's own small files (its lock files, its install token, the note
 * beside its home) that is read. The preview runs the branch's code, which can put anything in
 * its folder, so these are read only as plain files (`readPlainFile`).
 */
export const PREVIEW_FILE_MAX_BYTES = 64 * 1024;

/** The preview's install token in `home`, or null. */
export function previewToken(home: string): string | null {
  const token = readPlainFile(join(home, "install-token"), PREVIEW_FILE_MAX_BYTES)?.trim();
  return token || null;
}

/** A process is there (signal 0). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
