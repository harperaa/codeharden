import { lstatSync, readdirSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Settings } from "@codeden/contracts";

export const GiB = 1024 ** 3;
export type Size = { bytes: number; singleLinkBytes: number };
/** How long a measurement stays current, counted from when it finished. */
const FRESH_MS = 300000;
export async function free(home: string) {
  const fs = await statfs(home);
  return fs.bavail * fs.bsize;
}
/**
 * Bound each slice of directory work. Never follow links, including pnpm junctions. A file with
 * several hard links (a pnpm install's files, linked from its store) counts `size / links` at
 * each link, so one inode adds up to its size once however many measured folders reach it, and
 * a folder can be measured again on its own.
 */
export async function measure(root: string): Promise<Size> {
  let bytes = 0,
    singleLinkBytes = 0;
  const stack = [root];
  let batch = performance.now();
  while (stack.length) {
    const dir = stack.pop() as string;
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (performance.now() - batch > 8) {
          await setImmediate();
          batch = performance.now();
        }
        const file = join(dir, entry.name);
        if (entry.isDirectory()) stack.push(file);
        else if (entry.isFile()) {
          const s = lstatSync(file, { throwIfNoEntry: false });
          if (!s?.isFile()) continue;
          if (s.nlink === 1) singleLinkBytes += s.size;
          bytes += s.nlink > 1 ? s.size / s.nlink : s.size;
        }
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  return { bytes: Math.round(bytes), singleLinkBytes };
}
export function children(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}
export function inventory(home: string) {
  const base = join(home, "wt");
  return children(base)
    .filter((dir) => dir !== join(base, ".trash"))
    .flatMap(children);
}
type Entry = { size: Promise<Size>; value: Size | null; at: number | null };
const EMPTY: Size = { bytes: 0, singleLinkBytes: 0 };
/**
 * Sizes of the workspaces under a home (#224). One folder is measured at a time, each at most once
 * at a time; an entry is current for five minutes from when its measurement finished. The total
 * is the sum of the workspace folders' entries. A start never waits for a measurement: `blocked`
 * uses the last total (none yet: no limit) and measures in the background.
 */
export class StorageMeter {
  private cache = new Map<string, Entry>();
  private serial: Promise<unknown> = Promise.resolve();
  private total = 0;
  /** When the last total finished (0: never). */
  private refreshed = 0;
  private refreshing: Promise<number> | null = null;
  constructor(
    readonly home: string,
    private readonly walk: (root: string) => Promise<Size> = measure,
  ) {}
  /** The folder changed: measure it again in the background. The rest is left as it is. */
  invalidate(path: string) {
    const cached = this.cache.get(path);
    if (cached) cached.at = 0;
    void this.size(path)
      .then(() => this.sum())
      .catch(() => undefined);
  }
  /** The folder's size: its current entry, else one measurement queued (shared while it runs). */
  size(path: string): Promise<Size> {
    const cached = this.cache.get(path);
    if (cached && (cached.at === null || Date.now() - cached.at < FRESH_MS)) return cached.size;
    // An old value stays readable (`known`) while the new measurement runs.
    const entry: Entry = { size: Promise.resolve(EMPTY), value: cached?.value ?? null, at: null };
    const size = this.serial.then(() => this.walk(path));
    entry.size = size;
    this.serial = size.then(
      (value) => {
        entry.value = value;
        entry.at = Date.now();
      },
      () => {
        if (this.cache.get(path) === entry) this.cache.delete(path);
      },
    );
    this.cache.set(path, entry);
    return size;
  }
  /**
   * The folder's last measured size, never waited for (null: not measured yet). A missing or old
   * one is measured in the background, once (`size` shares a measurement while it runs).
   */
  known(path: string): Size | null {
    const cached = this.cache.get(path);
    if (!cached || (cached.at !== null && Date.now() - cached.at >= FRESH_MS))
      this.size(path).catch(() => undefined);
    return cached?.value ?? null;
  }
  /** The total from the entries measured so far, without measuring. */
  private sum(): number {
    const dirs = new Set([...inventory(this.home), join(this.home, "box-backups")]);
    let total = 0;
    for (const dir of dirs) total += this.cache.get(dir)?.value?.bytes ?? 0;
    this.total = total;
    return total;
  }
  /**
   * Measure the workspaces whose entries are missing or old, then the total. Callers that arrive
   * while it runs share it: one walk at a time.
   */
  refresh(): Promise<number> {
    if (this.refreshing) return this.refreshing;
    const run = (async () => {
      const dirs = [...inventory(this.home), join(this.home, "box-backups")];
      for (const dir of dirs) await this.size(dir);
      for (const path of this.cache.keys())
        if (!dirs.includes(path) && path.startsWith(join(this.home, "wt"))) this.cache.delete(path);
      const total = this.sum();
      this.refreshed = Date.now();
      return total;
    })();
    const shared = run.finally(() => {
      if (this.refreshing === shared) this.refreshing = null;
    });
    this.refreshing = shared;
    return shared;
  }
  /** The last measured total and when it finished (null: never measured). */
  last(): { bytes: number; at: number } | null {
    return this.refreshed ? { bytes: this.total, at: this.refreshed } : null;
  }
  /**
   * Why a new workspace may not be made now, or null. Free disk space is read now (cheap); the
   * total is the last one measured, never waited for: with none yet there is no limit, and an old
   * one is measured again in the background.
   */
  async blocked(policy: Settings["worktrees"], extraBytes = 0) {
    if ((await free(this.home)) < policy.reserveGiB * GiB + extraBytes)
      return "Free disk space is below the workspace reserve";
    if (Date.now() - this.refreshed > FRESH_MS) this.refresh().catch(() => undefined);
    if (!this.refreshed) return null;
    if (this.total + extraBytes >= policy.budgetGiB * GiB) return BUDGET_REACHED;
    return null;
  }
}
/**
 * CodeHarden (#224): the workspaces' last measured total and when, for the storage page's header
 * (`StorageReport.totalBytes`, `measuredAt`); nothing before the first measurement. Starts one in
 * the background when there is none or it is old (one at a time).
 */
export function hardenLastTotal(meter: StorageMeter): { totalBytes?: number; measuredAt?: string } {
  const last = meter.last();
  if (!last || Date.now() - last.at > FRESH_MS) meter.refresh().catch(() => undefined);
  return last ? { totalBytes: last.bytes, measuredAt: new Date(last.at).toISOString() } : {};
}
/** `StorageMeter.blocked`'s reason when the workspaces' total reached the budget. */
export const BUDGET_REACHED = "Workspace storage budget reached";
