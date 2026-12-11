import { codedenCredentialFiles, codedenSecretFolders } from "../policy/codeden-home";
import { isUnknownDir, isWin, type PathContext, pathApi, samePath } from "../policy/paths";
import { nothingOnDiskUnder } from "./file-system-names";
import { foldName } from "./name-fold";

/**
 * Which folders and paths the extra readings of `./file-system-names` and `./moved-folders` needn't
 * compare again (§11.2). This module is CodeHarden's.
 *
 * Reading a command from another folder changes only what its relative paths name: each becomes a
 * path under that folder (none of its words climbs with `..`). When no path under the folder can
 * be in CodeDen's home outside the session's own folders, or above the home, in any of the
 * readings (as written, folded where names fold, in Windows' plain form, and on disk), reading the
 * command from there finds nothing, and it is skipped. Likewise a plain path in the session's own
 * worktree is its own in folded form too. Every test here is on names alone (and, on this machine,
 * whether a folder is on disk), each context's folders prepared once.
 */

/** Characters that make a folder's name more than the plain name of one folder. */
const NOT_PLAIN = /[*?[\]{}$%~`'"\0]/;
/** On Windows also: a device or share (`\\?\`, `\\host`), a part ending in `.` or a space. */
const NOT_PLAIN_WIN = /^[\\/]{2}|[. ](?:[\\/]|$)/;

/** True when `value` names more than plain folders (see `NOT_PLAIN`); on Windows also a stream. */
function notPlain(value: string, win: boolean): boolean {
  if (NOT_PLAIN.test(value)) return true;
  return win ? NOT_PLAIN_WIN.test(value) || value.indexOf(":", 2) >= 0 : value.includes("\\");
}

/**
 * A word that climbs out of the folder it is read from: `..`, a part a wildcard may match `..`
 * with (`.*`, `.?`, `.[.]`: some shells match the dot folders so), or on Windows a part of dots
 * and spaces.
 */
const CLIMBS = /\.\.|(?:^|[\\/=:])\.[*?[]/;
const CLIMBS_WIN = /(?:^|[\\/=:])(?!\.(?:[\\/]|$))[. ]+(?:[\\/]|$)/;

/** True when `word` may name a path outside the folder it is read from. */
export function wordClimbs(word: string, ctx: PathContext): boolean {
  return CLIMBS.test(word) || (isWin(ctx) && CLIMBS_WIN.test(word));
}

/**
 * What reading a command from `moved` (`ctx` moved to another folder, `moved.dir`) can find in
 * CodeDen's home that reading it in `ctx` doesn't:
 *
 * - `nothing`: the folder is where `ctx` is; or none of the words read climbs (`climbs`, see
 *   `wordClimbs`), the folder's name is plain, no path under it is in the home outside the
 *   session's own folders, or above the home, as written and folded (`plainUnder`), and the
 *   reading by real paths finds nothing more under it (`nothingOnDiskUnder`).
 * - `on disk`: all that but the last: only where a path under it leads on disk can be in the home
 *   (`./file-system-names`' `ON_DISK_ONLY`).
 * - `anything`: the command is read again in full.
 */
export function movedReading(
  moved: PathContext,
  ctx: PathContext,
  climbs: boolean,
): "nothing" | "on disk" | "anything" {
  const folder = moved.dir;
  const home = ctx.codedenHome;
  if (!home || folder === undefined || isUnknownDir(folder) || moved.psDrive || ctx.psDrive) {
    return "anything";
  }
  const base = ctx.dir ?? ctx.cwd;
  if (isUnknownDir(base)) return "anything";
  if (samePath(folder, base, ctx)) return "nothing";
  const win = isWin(ctx);
  if (climbs || notPlain(folder, win)) return "anything";
  if (win && !sameRoot(folder, base, ctx)) return "anything";
  if (!plainUnder(folder, ctx, false)) return "anything";
  if (FOLDS.has(ctx.platform ?? process.platform) && !plainUnder(foldName(folder), ctx, true)) {
    return "anything";
  }
  return nothingOnDiskUnder(folder, ctx) ? "nothing" : "on disk";
}

/**
 * True when `abs`, an absolute path as `../policy/paths`' `resolveAgainst` gives it (folded when
 * `folded`), is a plain path (no wildcard, variable or Windows form) that is neither in CodeDen's
 * home outside the session's own folders nor above it (`plainUnder`): no check of the home finds
 * it in that form.
 */
export function plainPath(abs: string, ctx: PathContext, folded: boolean): boolean {
  return !notPlain(abs, isWin(ctx)) && plainUnder(abs, ctx, folded);
}

/** Platforms whose usual file systems compare names without regard to case (`./name-fold`). */
const FOLDS: ReadonlySet<string> = new Set(["darwin", "win32"]);

/** True when `a` and `b` are on the same drive (or share). */
function sameRoot(a: string, b: string, ctx: PathContext): boolean {
  const p = pathApi(ctx);
  return p.parse(a).root.toLowerCase() === p.parse(b).root.toLowerCase();
}

/** A context's home and own folders, as compared (see `prepare`). */
interface Prepared {
  /** Lower-cases on Windows, as `../policy/paths`' comparisons do. */
  key: (value: string) => string;
  sep: string;
  home: string;
  /** The session's own folders below the home that hold nothing guarded (`plainUnder`). */
  own: string[];
}

/** The prepared form of each context, as written and folded. Names alone, so they are kept. */
const prepared = new WeakMap<PathContext, { plain?: Prepared; folded?: Prepared }>();

/**
 * `ctx`'s home and own folders in the form `folded` says, each resolved once. A Windows home or
 * worktree given in another form (`CODEDE~1`) has no own folders here, so nothing in it is plain.
 */
function prepare(ctx: PathContext, folded: boolean): Prepared {
  let forms = prepared.get(ctx);
  if (!forms) {
    forms = {};
    prepared.set(ctx, forms);
  }
  const known = folded ? forms.folded : forms.plain;
  if (known) return known;
  const p = pathApi(ctx);
  const win = isWin(ctx);
  const form = (value: string) => (folded ? foldName(value) : value);
  const key = (value: string) => (win ? value.toLowerCase() : value);
  const norm = (value: string) => key(form(p.resolve(value)));
  const home = norm(ctx.codedenHome as string);
  const files = codedenCredentialFiles(ctx);
  const guarded = [...files, ...codedenSecretFolders(ctx)].map(norm);
  const folders = files.map((file) => norm(p.dirname(file)));
  const strange = win && [ctx.codedenHome as string, ctx.cwd].some((at) => notPlain(at, win));
  const own = strange
    ? []
    : [ctx.cwd, ...(ctx.extraRoots ?? [])]
        .map(norm)
        .filter(
          (root) =>
            within(root, home, p.sep) &&
            root !== home &&
            guarded.every((g) => !within(g, root, p.sep) && !within(root, g, p.sep)) &&
            folders.every((f) => !within(f, root, p.sep) && key(p.dirname(root)) !== f),
        );
  const made: Prepared = { key, sep: p.sep, home, own };
  if (folded) forms.folded = made;
  else forms.plain = made;
  return made;
}

/** True when the resolved path `abs` is `folder` or under it, compared as `ctx`'s paths are. */
export function underFolder(abs: string, folder: string, ctx: PathContext): boolean {
  const { key, sep } = prepare(ctx, false);
  return within(key(abs), key(folder), sep);
}

/** True when `value` is `root` or under it (both resolved and compared alike). */
function within(value: string, root: string, sep: string): boolean {
  if (value === root) return true;
  return value.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/**
 * True when no path under `at` (resolved; folded when `folded`) is CodeDen's home, above it, or in
 * it outside the session's own folders. An own folder (the worktree or an extra root below the
 * home) counts when no credential file or secret folder is in it or holds it, and no folder of a
 * credential file is in it or holds it directly (where a copy of the file would be). A check of
 * the home finds no such path: it is the session's own, or unrelated to the home.
 */
function plainUnder(at: string, ctx: PathContext, folded: boolean): boolean {
  const { key, sep, home, own } = prepare(ctx, folded);
  const value = key(at);
  if (within(home, value, sep)) return false;
  if (!within(value, home, sep)) return true;
  return own.some((root) => within(value, root, sep));
}
