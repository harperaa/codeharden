import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HARDEN_SESSION_TEMP_MARKER,
  HARDEN_SESSION_TEMP_NAME,
  HARDEN_SESSION_TEMP_PREFIX,
  type SessionOptions,
} from "@codeden/contracts";

/**
 * Each session's own temp folder (#235). This module is CodeHarden's; `session-host.ts` asks it in
 * one line as a session opens and in one line as it ends.
 *
 * Upstream's agents use the system temp folder (`/tmp`, `$TMPDIR`), shared with everything else on
 * the computer. Here the runner gives each session a folder of its own and points the agent's
 * `TMPDIR`, `TMP` and `TEMP` at it, so `mktemp` and the tools' own temp files stay with the session;
 * `SessionOptions.hardenTempDir` tells the permission rules, which count it as the session's own
 * and the system temp folders as outside (`packages/providers/src/harden/session-temp.ts`).
 *
 * Which folder:
 * - the worktree's `.tmp/` (made if missing, with a `.gitignore` of `*` so git sees nothing in it,
 *   and a `package.json` of `{}` so Node reads a `.js` there as it would in `/tmp`, not as the
 *   project's ES module), when its path is at most `MAX_TEMP_BYTES` long and nothing the runner
 *   didn't make is there (a person's or the project's own `.tmp`, a link, a file);
 * - otherwise a folder of the session's own in `/tmp` (`harden-tmp-XXXXXX`, made by `mkdtemp`, so
 *   only this user can open it and its name can't be guessed), which the runner removes when the
 *   session ends. Its real path is what the agent gets (`/private/tmp/…` on macOS).
 * On Windows, where nothing has the socket limit below, the worktree's `.tmp\` has no length limit.
 *
 * Why the length matters: a Unix socket's path is at most 103 bytes on macOS (104 with the ending
 * NUL; measured: Node binds 104, Python 103) and 107 on Linux, and tools put sockets in `$TMPDIR`
 * under names of their own (a VS Code IPC socket's name is 52 bytes, tsx's about 20, Python's
 * `multiprocessing` 31; Chrome on macOS keeps its singleton socket in the system's per-user folder
 * whatever `TMPDIR` says, measured). macOS's own per-user temp folder (`/var/folders/xx/<30>/T`) is 48 bytes,
 * and every tool there works under it, so a temp folder no longer than that leaves them the same
 * room they have by default. A worktree's `.tmp/` is
 * `<home>/.codeharden/wt/<project>/<8>/.tmp`, about 37 bytes plus the user and project names,
 * so on most computers the session gets the folder in `/tmp`.
 */

/** The folder's name in the worktree. */
export const SESSION_TEMP_NAME = HARDEN_SESSION_TEMP_NAME;
/** The longest temp folder path given: the length of macOS's own per-user temp folder. */
export const MAX_TEMP_BYTES = 48;
/** The name a session's own folder in `/tmp` starts with. */
export const FALLBACK_PREFIX = HARDEN_SESSION_TEMP_PREFIX;

const PACKAGE_JSON = "{}\n";

/** Where the session's temp folder is, and whether the runner made it for the session alone. */
export interface SessionTemp {
  dir: string;
  /** A folder of its own in `/tmp`, removed when the session ends. */
  own: boolean;
}

export interface SessionTempOptions {
  platform?: NodeJS.Platform;
  /** Where a session's own folder is made. Default `/tmp`; tests give their own. */
  fallbackRoot?: string;
  /** The longest worktree `.tmp` path used. Default `MAX_TEMP_BYTES`; tests give their own. */
  maxBytes?: number;
}

/** The length the path is given, or reached, by: whichever of its names is longer. */
function bytesOf(dir: string): number {
  let real = dir;
  try {
    real = realpathSync.native(path.dirname(dir));
  } catch {
    // The worktree's own name is the one to measure.
  }
  return Math.max(Buffer.byteLength(dir), Buffer.byteLength(path.join(real, SESSION_TEMP_NAME)));
}

/**
 * The worktree's `.tmp`, when it can be the session's temp folder: made and marked here, or marked
 * by the runner before. One that was there without the marker is the person's or the project's: it
 * is never marked or used, so cleaning up the worktree still answers for it.
 */
function inWorktree(cwd: string, maxBytes: number | undefined): string | undefined {
  const dir = path.join(cwd, SESSION_TEMP_NAME);
  if (maxBytes !== undefined && bytesOf(dir) > maxBytes) return undefined;
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return isMarked(cwd) ? dir : undefined;
  }
  writeFileSync(path.join(dir, ".gitignore"), HARDEN_SESSION_TEMP_MARKER, { flag: "wx" });
  writeFileSync(path.join(dir, "package.json"), PACKAGE_JSON, { flag: "wx" });
  return dir;
}

/**
 * Makes the session's temp folder for a session working in `cwd`, or returns undefined when
 * neither folder can be made (the session then keeps the system temp folders, as upstream).
 */
export function prepareSessionTemp(
  cwd: string,
  opts: SessionTempOptions = {},
): SessionTemp | undefined {
  const platform = opts.platform ?? process.platform;
  const maxBytes = platform === "win32" ? undefined : (opts.maxBytes ?? MAX_TEMP_BYTES);
  try {
    const dir = inWorktree(cwd, maxBytes);
    if (dir) return { dir, own: false };
  } catch {
    // A worktree that can't be written: try a folder of the session's own.
  }
  try {
    const root = opts.fallbackRoot ?? (platform === "win32" ? os.tmpdir() : "/tmp");
    const made = mkdtempSync(path.join(root, FALLBACK_PREFIX));
    return { dir: realpathSync.native(made), own: true };
  } catch {
    return undefined;
  }
}

/** `options` for the session's provider: its temp folder named, and the agent's variables at it. */
export function withSessionTemp(options: SessionOptions, temp: SessionTemp | undefined) {
  if (!temp) {
    const { hardenTempDir: _ignored, ...rest } = options;
    return rest as SessionOptions;
  }
  const { dir } = temp;
  return {
    ...options,
    hardenTempDir: dir,
    env: { ...options.env, TMPDIR: dir, TMP: dir, TEMP: dir },
  } satisfies SessionOptions;
}

/** Removes a session's own folder in `/tmp`; the worktree's `.tmp` stays, and goes, with the worktree. */
export function removeSessionTemp(temp: SessionTemp | undefined): void {
  if (!temp?.own || !path.basename(temp.dir).startsWith(FALLBACK_PREFIX)) return;
  rmSync(temp.dir, { recursive: true, force: true });
}

/** Whether the worktree's `.tmp` is a real folder that still carries the runner's own `.gitignore`. */
function isMarked(cwd: string): boolean {
  const dir = path.join(cwd, SESSION_TEMP_NAME);
  const marker = path.join(dir, ".gitignore");
  try {
    return (
      lstatSync(dir).isDirectory() &&
      lstatSync(marker).isFile() &&
      readFileSync(marker, "utf8") === HARDEN_SESSION_TEMP_MARKER
    );
  } catch {
    return false;
  }
}

/**
 * The ignored entries of worktree `cwd` that its removal has to answer for: all of them but the
 * session's own temp folder, which goes with the worktree (`workspace/recovery.ts` asks this in one
 * line; without it the runner's own `.tmp/` would keep every worktree). `entries` is what
 * `git ls-files --others --ignored --directory` lists. Only the entry `.tmp/` at the worktree's root
 * is left out, so only when git tracks nothing in it, and only while it carries the runner's
 * marker: a `.tmp/` the runner didn't make, and one anywhere else, still keeps the worktree.
 */
export function withoutSessionTemp(cwd: string, entries: readonly string[]): string[] {
  const own = `${SESSION_TEMP_NAME}/`;
  return entries.filter((entry) => entry !== own || !isMarked(cwd));
}

/** The folders made for the sessions each host opened, by session id. */
const MADE = new WeakMap<object, Map<string, SessionTemp>>();

/**
 * Called by the session host as a session opens (one line): makes its temp folder, remembers it
 * under the host, and returns the options with it. Any temp folder the options came with is
 * replaced; only the runner names one.
 */
export function hardenSessionTemp(
  host: object,
  options: SessionOptions,
  opts: SessionTempOptions = {},
): SessionOptions {
  const temp = prepareSessionTemp(options.cwd, opts);
  const made = MADE.get(host) ?? new Map<string, SessionTemp>();
  MADE.set(host, made);
  removeSessionTemp(made.get(options.sessionId));
  if (temp) made.set(options.sessionId, temp);
  else made.delete(options.sessionId);
  return withSessionTemp(options, temp);
}

/** Called by the session host when a session ends or fails to open (one line). */
export function releaseSessionTemp(host: object, sessionId: string): void {
  const made = MADE.get(host);
  const temp = made?.get(sessionId);
  made?.delete(sessionId);
  try {
    removeSessionTemp(temp);
  } catch {
    // The system cleans its temp folder in time; the session is over either way.
  }
}
