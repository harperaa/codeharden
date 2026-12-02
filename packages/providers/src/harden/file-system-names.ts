import { realpathSync } from "node:fs";
import type path from "node:path";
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
import { FOLDED, foldName } from "./name-fold";

/**
 * Paths the classifier guards, compared the way the file system resolves them (§11.2). This
 * module is CodeHarden's: upstream's checks of CodeDen's home call `asTheFileSystemNames` first,
 * one line each, and the readings here can only find more, never less.
 *
 * - Folded: on macOS and Windows, where the file system compares names without regard to case
 *   (and on macOS to how an accented letter is composed), the path and every folder of the
 *   context are compared in folded form (`./name-fold`).
 * - Real: a path that leads through a symbolic link already on disk (a link in the worktree or
 *   in a clone that points into the home) is compared where it leads. Only paths in the folders
 *   the agent works in are followed: the worktree and extra roots, temp and notes folders, the
 *   user's home (not on Windows), and the home's own real folder. A link the same command
 *   creates is not on disk yet when the command is judged.
 *
 * What a reading makes for a context is kept with that context object (`readingsOf`), which lives
 * for one judgement: the same word is checked several times, and every word of a command shares
 * its context.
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

/**
 * True when a check of `abs` against CodeDen's home `home` can find anything: one is the other,
 * or lies inside it, or (before its first wildcard or variable) above it. Both are compared as
 * given; the callers fold both or neither.
 */
function related(abs: string, home: string): boolean {
  const fixed = abs.split(NOT_LITERAL, 1)[0] ?? "";
  return fixed.startsWith(home) || home.startsWith(fixed);
}

/** What the readings made for one context. */
interface Readings {
  folded?: Marked;
  real?: { ctx: Marked; roots: string[]; home: string; moved: boolean };
  targets: Map<string, string>;
}

const readings = new WeakMap<PathContext, Readings>();

function readingsOf(ctx: PathContext): Readings {
  let made = readings.get(ctx);
  if (!made) {
    made = { targets: new Map() };
    readings.set(ctx, made);
  }
  return made;
}

/**
 * True when `check` finds `target` in one of the readings above. `check` is the caller itself
 * (`touchesCodedenCredentials`, `touchesCodedenHome`); a context these readings made is not read
 * again. False without a CodeDen home or a target, as the checks are.
 */
export function asTheFileSystemNames(
  target: string,
  ctx: PathContext,
  check: (target: string, ctx: PathContext) => boolean,
): boolean {
  const marks = ctx as Marked;
  if (!ctx.codedenHome || !target.trim() || marks[FOLDED] || marks[REAL]) return false;
  const folds = FOLDING.has(platformOf(ctx));
  if (folds) {
    const folded = foldedContext(ctx);
    const abs = foldName(resolveAgainst(target, ctx));
    if (related(abs, folded.codedenHome as string) && check(abs, folded)) return true;
  }
  const real = realReading(target, ctx, folds);
  return real !== undefined && check(real.target, real.ctx);
}

/**
 * What `read` finds with `ctx`'s folders in folded form, where names fold, with every path
 * comparison folded too (`../policy/paths`' `relative`); undefined elsewhere, without a CodeDen
 * home, or in a context these readings made. For the search walks of `../policy/codeden-search`,
 * whose roots are compared with the home's folders.
 */
export function inFoldedForm<T>(
  ctx: PathContext,
  read: (ctx: PathContext) => T | undefined,
): T | undefined {
  const marks = ctx as Marked;
  if (!ctx.codedenHome || marks[FOLDED] || marks[REAL]) return undefined;
  return FOLDING.has(platformOf(ctx)) ? read(foldedContext(ctx)) : undefined;
}

function foldedContext(ctx: PathContext): Marked {
  const kept = readingsOf(ctx);
  kept.folded ??= mapped(ctx, foldName, FOLDED);
  return kept.folded;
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
 * The path a link-free walk of `value` reaches: the real path of the deepest folder of it that
 * exists, with the rest of it as written. `value` itself when nothing of it exists.
 */
function realOf(value: string, p: path.PlatformPath): string {
  const rest: string[] = [];
  for (let at = value; ; ) {
    try {
      return p.join(realpathSync.native(at), ...rest.reverse());
    } catch {
      const up = p.dirname(at);
      if (up === at) return value;
      rest.push(p.basename(at));
      at = up;
    }
  }
}

/**
 * Where `target` leads on disk. A `..` after a link climbs from where the link leads, as the
 * file system does, not from the link's own folder: the walk follows the links before each `..`.
 */
function realTarget(target: string, ctx: PathContext): string {
  const p = pathApi(ctx);
  const raw = target.trim().replace(/^["']|["']$/g, "");
  const parts = raw.split(/[\\/]/);
  const up = parts.indexOf("..");
  if (up < 0) return realOf(resolveAgainst(target, ctx), p);
  const lead = parts.slice(0, up).join("/") || (/^[\\/]/.test(raw) ? "/" : ".");
  let at = realOf(resolveAgainst(lead, ctx), p);
  for (const part of parts.slice(up)) {
    if (part === "" || part === ".") continue;
    at = part === ".." ? p.dirname(realOf(at, p)) : p.join(at, part);
  }
  return realOf(at, p);
}

/**
 * `ctx` with every folder by its real path (and folded where names fold), marked; the folders
 * whose paths are followed (see the module's comment), CodeDen's home as compared in that
 * reading, and whether the home itself leads elsewhere.
 */
function realContext(ctx: PathContext, folds: boolean): NonNullable<Readings["real"]> {
  const kept = readingsOf(ctx);
  if (kept.real) return kept.real;
  const p = pathApi(ctx);
  const real = (value: string) => {
    const at = realOf(value, p);
    return folds ? foldName(at) : at;
  };
  const made = folds ? mapped(ctx, real, REAL, FOLDED) : mapped(ctx, real, REAL);
  const given = ctx.codedenHome as string;
  const home = realOf(given, p);
  const roots = [
    ctx.cwd,
    ...(ctx.extraRoots ?? []),
    ...(ctx.tempRoots ?? osTempRoots(ctx.platform)),
    ...(ctx.notesRoots ?? []),
    ...(isWin(ctx) ? [] : [homeOf(ctx)]),
    home,
  ].filter(Boolean);
  kept.real = { ctx: made, roots, home: made.codedenHome as string, moved: home !== given };
  return kept.real;
}

/**
 * The reading of `target` by real paths, or undefined when it adds nothing: the context isn't
 * this machine's, the path is outside the followed folders (or a network path), neither it nor
 * CodeDen's home leads anywhere else, or where it leads is unrelated to the home.
 */
function realReading(
  target: string,
  ctx: PathContext,
  folds: boolean,
): { target: string; ctx: Marked } | undefined {
  if (platformOf(ctx) !== process.platform) return undefined;
  const abs = resolveAgainst(target, ctx);
  if (isWin(ctx) && /^[\\/]{2}/.test(abs)) return undefined;
  const real = realContext(ctx, folds);
  // Folded where names fold, so a folder written in another case is still one of them.
  const where = folds ? foldedContext(ctx) : ctx;
  if (!real.roots.some((root) => isInside(abs, root, where))) return undefined;
  const targets = readingsOf(ctx).targets;
  let led = targets.get(target);
  if (led === undefined) {
    led = realTarget(target, ctx);
    targets.set(target, led);
  }
  if (led === abs && !real.moved) return undefined;
  const compared = folds ? foldName(led) : led;
  return related(compared, real.home) ? { target: compared, ctx: real.ctx } : undefined;
}
