import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { setImmediate } from "node:timers/promises";

/**
 * Where a project's files really are, for the checks before a first commit or push
 * (`setup-commit.ts`, `setup-secrets.ts`). A project can hold tens of thousands, and the server
 * has to answer meanwhile (Stop now, above all): the disk is only read asynchronously, a folder
 * once however many files are in it, and long lists are worked through with pauses.
 */

export interface Located {
  /** As git writes it, relative to the project. */
  path: string;
  /** Whether it is there now; a file of the history may not be. */
  exists: boolean;
  /** The real folder it is in, links and junctions resolved. */
  folder: string;
  /** A link, which git stores as one, whatever it leads to. */
  isLink: boolean;
  /** Its own real path; for a link to a file, the file it leads to. */
  real: string;
}

/** Longest stretch of work on a list before the server gets a turn. */
const STRETCH_MS = 8;

/** Does `each` for all items, giving the server a turn every few milliseconds. */
export async function unhurried<T>(items: Iterable<T>, each: (item: T) => void): Promise<void> {
  let since = performance.now();
  for (const item of items) {
    each(item);
    if (performance.now() - since < STRETCH_MS) continue;
    await setImmediate();
    since = performance.now();
  }
}

/** Files looked at together: enough to keep the disk busy, few enough to stay a short stretch. */
const AT_ONCE = 100;

export async function locate(dir: string, files: string[]): Promise<Located[]> {
  const folders = new Map<string, Promise<string>>();
  /** The real path of a folder, or of the nearest one that exists with the rest appended. */
  const folderOf = (path: string): Promise<string> => {
    let real = folders.get(path);
    if (!real) {
      real = realpath(path).catch(async () => {
        const parent = dirname(path);
        return parent === path ? path : join(await folderOf(parent), basename(path));
      });
      folders.set(path, real);
    }
    return real;
  };
  const one = async (path: string): Promise<Located> => {
    const at = join(dir, path);
    const [folder, found] = await Promise.all([folderOf(dirname(at)), lstat(at).catch(() => null)]);
    const isLink = found?.isSymbolicLink() ?? false;
    const leadsTo = isLink ? await realpath(at).catch(() => null) : null;
    const real = leadsTo ?? join(folder, basename(at));
    return { path, exists: found !== null, isLink, folder, real };
  };
  const located: Located[] = [];
  for (let at = 0; at < files.length; at += AT_ONCE) {
    located.push(...(await Promise.all(files.slice(at, at + AT_ONCE).map(one))));
  }
  return located;
}

/** Whether `path` is `root` or inside it; both real paths. */
export function within(root: string, path: string): boolean {
  const way = relative(root, path);
  return way !== ".." && !/^\.\.[\\/]/.test(way) && !isAbsolute(way);
}

/** The first few of a list for a person, and how many more there are. */
export function listed(found: string[]): string {
  const more = found.length > 10 ? ` and ${found.length - 10} more` : "";
  return `${found.slice(0, 10).join(", ")}${more}`;
}

export function inBatches<T>(items: T[], size: number): T[][] {
  const count = Math.ceil(items.length / size);
  return Array.from({ length: count }, (_, n) => items.slice(n * size, (n + 1) * size));
}
