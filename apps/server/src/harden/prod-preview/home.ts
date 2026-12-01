import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  HARDEN_HOME_DIRNAME,
  ProdPreviewHomeMode,
  UPSTREAM_HOME_DIRNAME,
} from "@codeden/contracts";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../../json-file";

/**
 * Where prod previews keep their homes: beside the app's home, never inside it
 * (`docs/codeharden-prod-preview.md`, "Homes"). The try-sandboxes guard set the rule: a second
 * server's home is never a real install's home or inside one. Worktrees live inside the app's
 * home, so a preview home is never inside a worktree either.
 */

/** `<app home>-prod-previews`: the folder of every prod preview's home. */
export function prodPreviewRoot(appHome: string): string {
  const home = resolve(appHome);
  return join(dirname(home), `${basename(home)}-prod-previews`);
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
 * Why `home` may not be a preview's home, or null when it may: it is (or is inside) the app's
 * own home, the installed app's default home or upstream's, or the app's home is inside it.
 */
export function prodPreviewHomeRefusal(opts: {
  home: string;
  appHome: string;
  userHome?: string;
  platform?: NodeJS.Platform;
}): string | null {
  const platform = opts.platform ?? process.platform;
  const userHome = opts.userHome ?? homedir();
  const home = comparable(opts.home, platform);
  const guarded = [
    opts.appHome,
    join(userHome, HARDEN_HOME_DIRNAME),
    join(userHome, UPSTREAM_HOME_DIRNAME),
  ];
  for (const dir of guarded) {
    const real = comparable(dir, platform);
    if (home === real || home.startsWith(`${real}${sep}`)) {
      return `The preview's home ${resolve(opts.home)} is (or is inside) the real home ${dir}: a preview never runs over a real install's data.`;
    }
    if (real.startsWith(`${home}${sep}`)) {
      return `The real home ${dir} is inside the preview's home ${resolve(opts.home)}.`;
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

/** How the home in `previewDir` was made, or null when there is none to reuse. */
export function readHomeNote(previewDir: string): HomeNote | null {
  if (!existsSync(dataDir(previewDir))) return null;
  const parsed = HomeNote.safeParse(readJsonFile(join(previewDir, NOTE)));
  return parsed.success ? parsed.data : null;
}

/** Make a new, empty preview folder (an old one is removed first) and note how it is filled. */
export function freshHome(previewDir: string, note: HomeNote): string {
  removeHome(previewDir);
  const data = dataDir(previewDir);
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
 * not a link: anything else is left alone. Links inside it are removed, never followed.
 */
export function removeHome(previewDir: string): void {
  const name = basename(previewDir);
  if (!/^[A-Za-z0-9_-]+$/.test(name) || !basename(dirname(previewDir)).endsWith("-prod-previews")) {
    throw new Error(`Not a prod preview's folder: ${previewDir}`);
  }
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(previewDir);
  } catch {
    return;
  }
  if (!stat.isDirectory()) throw new Error(`Not a folder: ${previewDir}`);
  rmSync(previewDir, { recursive: true, force: true });
}

/** The live pid a home's lock file names (`server.json`, `runner/runner.json`), or null. */
export function livePid(file: string, alive: (pid: number) => boolean): number | null {
  try {
    const pid = (JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : null;
  } catch {
    return null;
  }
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
