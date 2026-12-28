import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";

/**
 * Reading a file that someone else's code can put in place (a session's worktree, a project
 * folder, a prod preview's home) without letting it hold up the server. A plain read of a named
 * pipe waits for a writer forever, on the server's own thread; a link reads wherever it points; a
 * huge file fills memory. So the file must be a regular file, not a link, and no bigger than a
 * cap, both before it is opened and once it is open (it could be swapped in between), and it is
 * opened without following a link and without waiting (`O_NOFOLLOW`, `O_NONBLOCK`).
 */

/** The largest file read this way unless the caller says otherwise. */
export const PLAIN_FILE_MAX_BYTES = 1024 * 1024;

/** True when `path` is a regular file (a link to one doesn't count), whatever its size. */
export function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/** True when `path` is a folder (a link to one doesn't count). */
export function isRealFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The text of `path` when it is a regular file of at most `maxBytes`; null for anything else
 * (missing, a link, a named pipe, a folder, a device, too big, unreadable). Never waits.
 */
export function readPlainFile(path: string, maxBytes = PLAIN_FILE_MAX_BYTES): string | null {
  try {
    const before = lstatSync(path);
    if (!before.isFile() || before.size > maxBytes) return null;
  } catch {
    return null;
  }
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
  } catch {
    return null;
  }
  try {
    const open = fstatSync(fd);
    if (!open.isFile() || open.size > maxBytes) return null;
    // One byte more than allowed: a file that grew past the cap since is refused, not cut off.
    const buffer = Buffer.allocUnsafe(Math.min(open.size, maxBytes) + 1);
    let total = 0;
    while (total < buffer.length) {
      const read = readSync(fd, buffer, total, buffer.length - total, null);
      if (read === 0) break;
      total += read;
    }
    if (total > maxBytes || total > open.size) return null;
    return buffer.subarray(0, total).toString("utf8");
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** `readPlainFile`, parsed as JSON; null when it can't be read or isn't JSON. */
export function readPlainJson(path: string, maxBytes = PLAIN_FILE_MAX_BYTES): unknown {
  const text = readPlainFile(path, maxBytes);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
