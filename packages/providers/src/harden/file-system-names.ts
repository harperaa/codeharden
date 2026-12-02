import {
  extraReading,
  extraReadingMatched,
  extraReadingUnfinished,
  plainReading,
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

/** A path context with the marks of the readings made for it. */
type Marked = PathContext & { [FOLDED]?: true; [REAL]?: true };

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
      const found = readings(target, ctx, check);
      if (found) extraReadingMatched();
      return found;
    },
    () => unfinishedAsks(FAILED),
  );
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
    if (related(abs, folded.codedenHome as string) && check(abs, folded)) return true;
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
      const found = FOLDING.has(platformOf(ctx)) ? read(foldedContext(ctx)) : undefined;
      if (found !== undefined) extraReadingMatched();
      return found;
    },
    () => (unfinishedAsks(FAILED) ? (home as T) : undefined),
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
    tempRoots: (ctx.tempRoots ?? osTempRoots(ctx.platform)).map(map),
  };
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

/** The followed folders as given (see the module's comment). */
function givenRoots(ctx: PathContext): string[] {
  return [
    ctx.cwd,
    ...(ctx.extraRoots ?? []),
    ...(ctx.tempRoots ?? osTempRoots(ctx.platform)),
    ...(ctx.notesRoots ?? []),
    ...(isWin(ctx) ? [] : [homeOf(ctx)]),
  ].filter(Boolean);
}

/** A walker for `ctx` whose followed folders are `roots`, compared as `where` compares paths. */
function walkerFor(ctx: PathContext, roots: string[], disk: DiskReading): Walker {
  const platform = platformOf(ctx);
  const folds = FOLDING.has(platform);
  const where = folds ? foldedContext(ctx) : ctx;
  const key = `${platform}\0${roots.join("\0")}`;
  const followed = (at: string) => {
    const memo = `${key}\0${at}`;
    const known = disk.followed.get(memo);
    if (known !== undefined) return known;
    const found = roots.some((root) => isInside(at, root, where) || isInside(root, at, where));
    disk.followed.set(memo, found);
    return found;
  };
  return { p: pathApi(ctx), win: isWin(ctx), darwin: platform === "darwin", followed, disk, key };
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
