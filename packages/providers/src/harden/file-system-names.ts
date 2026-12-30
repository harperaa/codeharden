import {
  extraReading,
  extraReadingMatched,
  extraReadingUnfinished,
  plainReading,
  spendExtra,
} from "../policy/harden-scan";
import {
  homeOf,
  isInside,
  isUnknownDir,
  isWin,
  osTempRoots,
  type PathContext,
  pathApi,
  resolveAgainst,
  tempRootsOf,
} from "../policy/paths";
import {
  type DiskReading,
  diskReading,
  isUnfinished,
  type Unfinished,
  type Walker,
  walkTo,
} from "./disk-walk";
import { FOLDED, foldName } from "./name-fold";
import { plainPath, underFolder } from "./plain-folders";
import { inWindowsForms } from "./windows-names";

export { MAX_LINKS, MAX_STEPS } from "./disk-walk";

/**
 * Paths the classifier guards, compared the way the file system resolves them (§11.2). This
 * module is CodeHarden's: upstream's checks of CodeDen's home call `asTheFileSystemNames` first,
 * one line each, and the readings here can only find more, never less.
 *
 * - Folded: on macOS and Windows, where the file system compares names without regard to case
 *   (and on macOS to how an accented letter is composed), the path and every folder of the
 *   context are compared in folded form (`./name-fold`).
 * - Real: a path that leads through a symbolic link on disk (a link in the worktree or in a clone
 *   that points into the home) is compared where it leads. The path is walked part by part from
 *   the top, a link at a time (`./disk-walk`), and only inside the followed folders (the worktree
 *   and extra roots, temp and notes folders, the user's home except on Windows) and the folders
 *   above them: where a link leads anywhere else, the rest is read as written, and network
 *   locations are never looked at. A walk that can't be finished (too many parts or links, a look
 *   without an answer) asks with the home's weight and a reason that says why. A link the same
 *   command creates is not on disk yet when the command is judged.
 * - Windows forms: a device or share prefix, trailing dots and spaces and short names, read in
 *   their plain form (`./windows-names`).
 *
 * Nothing found on disk is kept past the judgement it was found for: the next judgement looks
 * again, so a link made in between is seen. Every look counts against the judgement's work limit.
 * An error inside these readings asks; it never ends the judgement (`extraReading`).
 */

/** Marks a context made for the reading by real paths. */
const REAL = Symbol("compared by real path");

/**
 * Marks a context moved to another folder (`dir`) for the moved-folder reading
 * (`./moved-folders`), where no path under that folder can be in CodeDen's home but by where it
 * leads on disk (`./plain-folders`' `movedReading`): a path there is only read by real paths, and
 * a path elsewhere is read where the command is (`readOnDiskOnly`).
 */
export const ON_DISK_ONLY = Symbol("only read on disk");

/** A path context with the marks of the readings made for it. */
type Marked = PathContext & { [FOLDED]?: true; [REAL]?: true; [ON_DISK_ONLY]?: true };

/**
 * True when the checks of CodeDen's home have nothing more to compare for a path in `ctx` after
 * `asTheFileSystemNames`: a context marked `ON_DISK_ONLY`, whose paths are settled by their names
 * and by the reading by real paths (but not one that reading made, which compares where a path
 * leads).
 */
export function readOnDiskOnly(ctx: PathContext): boolean {
  const marks = ctx as Marked;
  return marks[ON_DISK_ONLY] === true && !marks[REAL] && !plainReading();
}

/** Platforms whose usual file systems compare names without regard to case. */
const FOLDING: ReadonlySet<string> = new Set(["darwin", "win32"]);

const platformOf = (ctx: PathContext) => ctx.platform ?? process.platform;

/** Where a path stops being literal: a wildcard, a variable, a brace expansion. */
const NOT_LITERAL = /[*?[{$%]/;

/** The reason of the ask when one of these readings fails. */
const FAILED = "Names a path that couldn't be checked against CodeDen's own files";

/**
 * True when a check of `abs` against CodeDen's home `home` can find anything: one is the other,
 * or lies inside it, or (before its first wildcard or variable) above it. Both are compared as
 * given; the callers fold both or neither.
 */
function related(abs: string, home: string): boolean {
  const fixed = abs.split(NOT_LITERAL, 1)[0] ?? "";
  return fixed.startsWith(home) || home.startsWith(fixed);
}

/** The folded contexts made so far. Folding reads nothing on disk, so they are kept. */
const foldedContexts = new WeakMap<PathContext, Marked>();

/** The real-path reading of one context: its folders where they lead, and what is followed. */
interface RealContext {
  ctx: Marked;
  /** The followed folders, as given and where they lead. */
  roots: string[];
  /** CodeDen's home where it leads, as compared (folded where names fold). */
  home: string;
  /** True when the home leads elsewhere than its path as given. */
  moved: boolean;
}

/** Each judgement's real-path readings of its contexts, by its disk reading. */
const realContexts = new WeakMap<DiskReading, WeakMap<PathContext, RealContext | Unfinished>>();

/**
 * True when the judgement must ask about an extra reading that couldn't be finished (`reason`):
 * the judgement asks with that reason (`extraReadingUnfinished`), or, without one that collects
 * it, the caller asks by finding the home.
 */
function unfinishedAsks(reason: string): boolean {
  return !extraReadingUnfinished(reason);
}

/**
 * True when `check` finds `target` in one of the readings above. `check` is the caller itself
 * (`touchesCodedenCredentials`, `touchesCodedenHome`); a context these readings made is not read
 * again. False without a CodeDen home or a target, as the checks are. A reading that can't be
 * finished, or fails, asks (see `unfinishedAsks`).
 */
export function asTheFileSystemNames(
  target: string,
  ctx: PathContext,
  check: (target: string, ctx: PathContext) => boolean,
): boolean {
  const marks = ctx as Marked;
  if (!ctx.codedenHome || !target.trim() || plainReading() || marks[FOLDED] || marks[REAL]) {
    return false;
  }
  return extraReading(
    () => {
      // A command's words are checked many times over (each check, each way it is read): each
      // path is read once per context and check in a judgement.
      const disk = diskReading();
      let byCheck = disk.found.get(ctx);
      if (!byCheck) {
        byCheck = new Map();
        disk.found.set(ctx, byCheck);
      }
      let known = byCheck.get(check);
      if (!known) {
        known = new Map();
        byCheck.set(check, known);
      }
      const before = known.get(target);
      if (before !== undefined) return before;
      // Each reading compares the path a few times over, and may walk it on disk.
      spendExtra(target.length + CALL_COST);
      const found = marks[ON_DISK_ONLY]
        ? onDiskOnly(target, ctx, check)
        : readings(target, ctx, check);
      if (found) extraReadingMatched();
      known.set(target, found);
      return found;
    },
    () => unfinishedAsks(FAILED),
    false,
  );
}

/** What one call of these readings counts against the extra readings' limit, besides the path. */
const CALL_COST = 32;

/**
 * The reading in a context marked `ON_DISK_ONLY`: a path under its folder by real paths alone (its
 * names find nothing there); a path elsewhere names what it names where the command is, which is
 * read there, so nothing here.
 */
function onDiskOnly(
  target: string,
  ctx: PathContext,
  check: (target: string, ctx: PathContext) => boolean,
): boolean {
  const folder = ctx.dir;
  if (folder === undefined || !underFolder(resolveAgainst(target, ctx), folder, ctx)) return false;
  const real = realReading(target, ctx, FOLDING.has(platformOf(ctx)));
  if (isUnfinished(real)) return unfinishedAsks(real.unfinished);
  return real !== undefined && check(real.target, real.ctx);
}

function readings(
  target: string,
  ctx: PathContext,
  check: (target: string, ctx: PathContext) => boolean,
): boolean {
  if (inWindowsForms(target, ctx, check)) return true;
  const folds = FOLDING.has(platformOf(ctx));
  if (folds) {
    const folded = foldedContext(ctx);
    const abs = foldName(resolveAgainst(target, ctx));
    // A plain path in the session's own worktree is its own in every form: nothing to compare.
    const plain = () => plainPath(abs, ctx, true);
    if (related(abs, folded.codedenHome as string) && !plain() && check(abs, folded)) return true;
  }
  const real = realReading(target, ctx, folds);
  if (isUnfinished(real)) return unfinishedAsks(real.unfinished);
  return real !== undefined && check(real.target, real.ctx);
}

/**
 * What `read` finds with `ctx`'s folders in folded form, where names fold, with every path
 * comparison folded too (`../policy/paths`' `relative`); undefined elsewhere, without a CodeDen
 * home, or in a context these readings made. For the search walks of `../policy/codeden-search`,
 * whose roots are compared with the home's folders, so a root is what it finds; when the reading
 * fails, the home is (which asks).
 */
export function inFoldedForm<T extends string>(
  ctx: PathContext,
  read: (ctx: PathContext) => T | undefined,
): T | undefined {
  const marks = ctx as Marked;
  const home = ctx.codedenHome;
  if (!home || plainReading() || marks[FOLDED] || marks[REAL]) return undefined;
  return extraReading(
    () => {
      if (!FOLDING.has(platformOf(ctx))) return undefined;
      spendExtra(CALL_COST);
      const found = read(foldedContext(ctx));
      if (found !== undefined) extraReadingMatched();
      return found;
    },
    () => (unfinishedAsks(FAILED) ? (home as T) : undefined),
    undefined,
  );
}

function foldedContext(ctx: PathContext): Marked {
  let folded = foldedContexts.get(ctx);
  if (!folded) {
    folded = mapped(ctx, foldName, FOLDED);
    foldedContexts.set(ctx, folded);
  }
  return folded;
}

/** `ctx` with each of its folders mapped by `map`, and marked. */
function mapped(ctx: PathContext, map: (value: string) => string, ...marks: symbol[]): Marked {
  const each = (values: readonly string[] | undefined) => values?.map(map);
  const out: Marked = {
    ...ctx,
    cwd: map(ctx.cwd),
    home: map(homeOf(ctx)),
    tempRoots: systemTemp(ctx).map(map),
  };
  // The session's own temp folder (`./session-temp`), mapped the same way.
  if (ctx.sessionTemp) out.sessionTemp = each(ctx.sessionTemp);
  if (ctx.dir !== undefined && !isUnknownDir(ctx.dir)) out.dir = map(ctx.dir);
  if (ctx.codedenHome !== undefined) out.codedenHome = map(ctx.codedenHome);
  if (ctx.artifactsDir !== undefined) out.artifactsDir = map(ctx.artifactsDir);
  if (ctx.extraRoots) out.extraRoots = each(ctx.extraRoots);
  if (ctx.notesRoots) out.notesRoots = each(ctx.notesRoots);
  // Enumerable, so a context spread from this one (`{ ...ctx, dir }`) keeps the marks.
  for (const mark of marks) Object.defineProperty(out, mark, { value: true, enumerable: true });
  return out;
}

/**
 * Where `target` leads on disk (`walkTo`), from the path it names: its start as the shell
 * expands it (`~`, `$HOME`, the current folder), then each part as written, `..` included.
 */
function realTarget(target: string, ctx: PathContext, walker: Walker): string | Unfinished {
  const raw = target.trim().replace(/^["']|["']$/g, "");
  const parts = raw.split(/[\\/]/);
  const up = parts.indexOf("..");
  if (up < 0) return walkTo(resolveAgainst(target, ctx), walker);
  const lead = parts.slice(0, up).join("/") || (/^[\\/]/.test(raw) ? "/" : ".");
  const start = resolveAgainst(lead, ctx);
  const sep = walker.win ? "\\" : "/";
  return walkTo(`${start}${sep}${parts.slice(up).join(sep)}`, walker);
}

/** The system temp folders, whether or not the session has its own (`./session-temp`). */
function systemTemp(ctx: PathContext): readonly string[] {
  return ctx.tempRoots ?? osTempRoots(ctx.platform);
}

/** The followed folders as given (see the module's comment). */
function givenRoots(ctx: PathContext): string[] {
  return [
    ctx.cwd,
    ...(ctx.extraRoots ?? []),
    // Links are followed in the session's own temp folder and in the system's: a link left in
    // `/tmp` still leads where it points, though writing there is no longer the session's own.
    ...tempRootsOf(ctx),
    ...systemTemp(ctx),
    ...(ctx.notesRoots ?? []),
    ...(isWin(ctx) ? [] : [homeOf(ctx)]),
  ].filter(Boolean);
}

/** A walker for `ctx` whose followed folders are `roots`, compared as `where` compares paths. */
function walkerFor(ctx: PathContext, roots: string[], disk: DiskReading): Walker {
  const platform = platformOf(ctx);
  const key = `${platform}\0${roots.join("\0")}`;
  const known = disk.walkers.get(key);
  if (known) return known;
  const p = pathApi(ctx);
  const win = isWin(ctx);
  // Compared as `../policy/paths`' `isInside` compares them (folded where names fold, Windows'
  // in any case), each followed folder resolved once.
  const folds = FOLDING.has(platform);
  const compared = (value: string) => {
    const resolved = p.resolve(value);
    const lower = win ? resolved.toLowerCase() : resolved;
    return folds ? foldName(lower) : lower;
  };
  const prepared = roots.map(compared);
  const memo = new Map<string, boolean>();
  const followed = (at: string) => {
    const before = memo.get(at);
    if (before !== undefined) return before;
    const value = compared(at);
    const found = prepared.some((root) => within(value, root, p.sep) || within(root, value, p.sep));
    memo.set(at, found);
    return found;
  };
  const made: Walker = {
    p,
    win,
    darwin: platform === "darwin",
    followed,
    disk,
    key,
    walks: new Map(),
  };
  disk.walkers.set(key, made);
  return made;
}

/** True when `value` is `root` or under it (both resolved and compared alike). */
function within(value: string, root: string, sep: string): boolean {
  if (value === root) return true;
  return value.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/**
 * `ctx`'s real-path reading in this judgement: every folder where it leads (and folded where
 * names fold), marked; `Unfinished` when one of them can't be walked within the limits.
 */
function realContext(
  ctx: PathContext,
  folds: boolean,
  disk: DiskReading,
): RealContext | Unfinished {
  let contexts = realContexts.get(disk);
  if (!contexts) {
    contexts = new WeakMap();
    realContexts.set(disk, contexts);
  }
  const known = contexts.get(ctx);
  if (known) return known;
  const given = givenRoots(ctx);
  const home = ctx.codedenHome as string;
  const walker = walkerFor(ctx, [...given, home], disk);
  let unfinished: Unfinished | undefined;
  const real = (value: string) => {
    const at = walkTo(value, walker);
    if (isUnfinished(at)) unfinished ??= at;
    const led = isUnfinished(at) ? value : at;
    return folds ? foldName(led) : led;
  };
  const made = folds ? mapped(ctx, real, REAL, FOLDED) : mapped(ctx, real, REAL);
  const homeAt = walkTo(home, walker);
  const homeLed = isUnfinished(homeAt) ? home : homeAt;
  const out: RealContext | Unfinished = unfinished ??
    (isUnfinished(homeAt) ? homeAt : undefined) ?? {
      ctx: made,
      roots: [...given, ...givenRoots(made), homeLed],
      home: made.codedenHome as string,
      moved: homeLed !== home,
    };
  contexts.set(ctx, out);
  return out;
}

/**
 * The reading of `target` by real paths: undefined when it adds nothing (the context isn't this
 * machine's, the path is outside the followed folders, neither it nor CodeDen's home leads
 * anywhere else, or where it leads is unrelated to the home), `Unfinished` when it can't be
 * walked within the limits.
 */
function realReading(
  target: string,
  ctx: PathContext,
  folds: boolean,
): { target: string; ctx: Marked } | Unfinished | undefined {
  if (platformOf(ctx) !== process.platform) return undefined;
  const abs = resolveAgainst(target, ctx);
  if (isWin(ctx) && /^[\\/]{2}/.test(abs)) return undefined;
  const where = folds ? foldedContext(ctx) : ctx;
  if (!givenRoots(ctx).some((root) => isInside(abs, root, where))) return undefined;
  const disk = diskReading();
  const real = realContext(ctx, folds, disk);
  if (isUnfinished(real)) return real;
  const led = realTarget(target, ctx, walkerFor(ctx, real.roots, disk));
  if (isUnfinished(led)) return led;
  if (led === abs && !real.moved) return undefined;
  const compared = folds ? foldName(led) : led;
  return related(compared, real.home) ? { target: compared, ctx: real.ctx } : undefined;
}

/**
 * Where `target` leads on disk, walked as the reading by real paths walks it; as written when the
 * context isn't this machine's. Undefined when the walk can't be finished. For the system temp
 * folders (`./system-temp`), whose links may lead out of them.
 */
export function whereItLeads(target: string, ctx: PathContext): string | undefined {
  const abs = resolveAgainst(target, ctx);
  if (platformOf(ctx) !== process.platform || (isWin(ctx) && /^[\\/]{2}/.test(abs))) return abs;
  return extraReading(
    () => {
      const led = realTarget(target, ctx, walkerFor(ctx, givenRoots(ctx), diskReading()));
      return isUnfinished(led) ? undefined : led;
    },
    () => undefined,
    undefined,
  );
}

/**
 * True when the reading by real paths finds nothing more for a path under `folder` (absolute, no
 * `..`) than for the path as written: the context isn't this machine's; or CodeDen's home leads
 * nowhere else and either nothing under `folder` is in a followed folder or `folder` isn't on disk
 * (with no link on the way to it), so no part of such a path is a link. For the moved-folder
 * reading (`./moved-folders`), which then needn't read a command from `folder` again.
 */
export function nothingOnDiskUnder(folder: string, ctx: PathContext): boolean {
  if (platformOf(ctx) !== process.platform) return true;
  const disk = diskReading();
  const real = realContext(ctx, FOLDING.has(platformOf(ctx)), disk);
  if (isUnfinished(real) || real.moved) return false;
  const walker = walkerFor(ctx, real.roots, disk);
  if (!walker.followed(folder)) return true;
  const led = walkTo(folder, walker);
  // Not looked at: a folder above it isn't there (or is a network one, never followed).
  return led === folder && disk.looks.get(folder)?.kind !== "entry";
}
