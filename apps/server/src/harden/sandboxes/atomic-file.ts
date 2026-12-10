import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

/**
 * Write a small JSON file of the fork's whole, or not at all (final review, minor 7): the text
 * goes to a temporary file beside it (0600), which is flushed to the disk (`fsync`) and then
 * renamed over the old one, so a crash, a power loss or a full disk mid-write leaves the previous
 * version, never a cut-off one. The folder is flushed too where the system allows it (it does on
 * macOS and Linux; Windows can't open a folder for that, which is skipped). Throws on failure.
 */
export function writeJsonAtomic(file: string, value: unknown): void {
  const folder = dirname(file);
  mkdirSync(folder, { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = openSync(temp, "w", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(temp, 0o600);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
  syncFolder(folder);
}

/** Flush a folder's entries (the rename) where the system allows it; never throws. */
function syncFolder(folder: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(folder, "r");
    fsyncSync(fd);
  } catch {
    // Not supported here (Windows): the rename itself is still atomic.
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Nothing to do.
      }
    }
  }
}
