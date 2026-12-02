import type path from "node:path";
import { currentJudgement, extraReadingMatched, plainReading, spend } from "../policy/harden-scan";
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
import { type Look, look } from "./disk-looks";
import { FOLDED, foldName } from "./name-fold";
import { inWindowsForms } from "./windows-names";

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
 *   the top, a link at a time (`./disk-looks`), and only inside the followed folders (the
 *   worktree and extra roots, temp and notes folders, the user's home except on Windows) and the
 *   folders above them: where a link leads anywhere else, the rest is read as written, and
 *   network locations are never looked at. A walk that needs more than `MAX_STEPS` parts or
 *   `MAX_LINKS` links, or a look without an answer, asks. A link the same command creates is not
 *   on disk yet when the command is judged.
 * - Windows forms: a device or share prefix, trailing dots and spaces and short names, read in
 *   their plain form (`./windows-names`).
 *
 * Nothing found on disk is kept past the judgement it was found for (`currentJudgement`): the
 * next judgement looks again, so a link made in between is seen. Every look counts against the
 * command's work limit (`spend`).
 */

/** Marks a context made for the reading by real paths. */
const REAL = Symbol("compared by real path");

/** A path context with the marks of the readings made for it. */
type Marked = PathContext & { [FOLDED]?: true; [REAL]?: true };

/** Platforms whose usual file systems compare names without regard to case. */
const FOLDING: ReadonlySet<string> = new Set(["darwin", "win32"]);

/** Parts of one path walked at most, the parts links add included. */
export const MAX_STEPS = 128;
/** Links followed for one path at most (the systems' own limits are 32 to 40). */
export const MAX_LINKS = 32;
/** What one look on disk counts against the work limit, in characters (`spend`). */
const LOOK_COST = 256;

/** Folders that are network or automount locations wherever they are: never looked at. */
const NETWORK_POSIX = /^\/(?:net|Network|afs)(?:\/|$)/;
const NETWORK_DARWIN = /^\/(?:home|System\/Volumes\/Data\/home)(?:\/|$)/;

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

/**
 * What one judgement found on disk: each look, each walk and whether a path is followed (by the
 * followed folders' key and the path), and each context's real-path reading. A command's words
 * are checked many times over (each check, each way the command is read), so each is walked once.
 */
interface DiskReading {
  judgement: number | undefined;
  looks: Map<string, Look>;
  walks: Map<string, string | undefined>;
  followed: Map<string, boolean>;
  contexts: WeakMap<PathContext, RealContext | undefined>;
}

let kept: DiskReading | undefined;

/** The disk reading of the current judgement; a new one outside a judgement. */
function diskReading(): DiskReading {
  const judgement = currentJudgement();
  if (judgement !== undefined && kept?.judgement === judgement) return kept;
  const made: DiskReading = {
    judgement,
    looks: new Map(),
    walks: new Map(),
    followed: new Map(),
    contexts: new WeakMap(),
  };
  if (judgement !== undefined) kept = made;
  return made;
}

/**
 * True when `check` finds `target` in one of the readings above, or the real-path reading can't
 * be finished within its limits. `check` is the caller itself (`touchesCodedenCredentials`,
 * `touchesCodedenHome`); a context these readings made is not read again. False without a
 * CodeDen home or a target, as the checks are.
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
  const found = readings(target, ctx, check);
  if (found) extraReadingMatched();
  return found;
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
  if (real === "unfinished") return true;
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
  if (!ctx.codedenHome || plainReading() || marks[FOLDED] || marks[REAL]) return undefined;
  const found = FOLDING.has(platformOf(ctx)) ? read(foldedContext(ctx)) : undefined;
  if (found !== undefined) extraReadingMatched();
  return found;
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

/** How to walk paths for one context in one judgement. */
interface Walker {
  p: path.PlatformPath;
  win: boolean;
  darwin: boolean;
  /** True when a path may be looked at: inside or above a followed folder, not a network one. */
  followed: (at: string) => boolean;
  disk: DiskReading;
  /** The followed folders and how they are compared, as one key for the judgement's memos. */
  key: string;
}

function looked(walker: Walker, at: string): Look {
  const known = walker.disk.looks.get(at);
  if (known) return known;
  spend(LOOK_COST);
  const found = look(at);
  walker.disk.looks.set(at, found);
  return found;
}

/** `\\?\C:\x` as `C:\x`; a device or volume path as it is. */
const plainWindows = (value: string) => (/^\\\\\?\\[a-z]:/i.test(value) ? value.slice(4) : value);

const MISSING: Look = { kind: "missing" };

/**
 * True when no file can have `part` as its name (longer than 255 bytes, on Windows 255 UTF-16
 * units): a long message word ends there without a look.
 */
function tooLongForAName(part: string, walker: Walker): boolean {
  return walker.win ? part.length > 255 : Buffer.byteLength(part, "utf8") > 255;
}

/** True for a network location that is never looked at. */
function network(at: string, walker: Walker): boolean {
  if (walker.win) return /^[\\/]{2}/.test(at);
  return NETWORK_POSIX.test(at) || (walker.darwin && NETWORK_DARWIN.test(at));
}

/**
 * Where the absolute path `abs` (parts as written, `..` included) leads on disk: walked from its
 * top a part at a time, each link replaced by where it points, so a `..` climbs from where a link
 * leads, as the file system does. Where the walk leaves the followed folders, or a part isn't
 * there, the rest is read as written. Undefined when it takes more than `MAX_STEPS` parts or
 * `MAX_LINKS` links, or a look gets no answer. Each path is walked once in a judgement.
 */
function walkTo(abs: string, walker: Walker): string | undefined {
  const key = `${walker.key}\0${abs}`;
  const { walks } = walker.disk;
  if (walks.has(key)) return walks.get(key);
  // Counted as read: a command's words are walked one after another.
  spend(abs.length);
  const led = walkFresh(abs, walker);
  walks.set(key, led);
  return led;
}

function walkFresh(abs: string, walker: Walker): string | undefined {
  const { p } = walker;
  const top = p.parse(abs).root;
  let at = top;
  const queue = abs.slice(top.length).split(/[\\/]/);
  let steps = 0;
  let links = 0;
  let rewalked = false;
  while (queue.length > 0) {
    const part = queue.shift() as string;
    if (part === "" || part === ".") continue;
    if (++steps > MAX_STEPS) return undefined;
    if (part === "..") {
      at = p.dirname(at);
      continue;
    }
    const next = p.join(at, part);
    if (network(next, walker) || !walker.followed(next)) return p.resolve(next, ...queue);
    const found = tooLongForAName(part, walker) ? MISSING : looked(walker, next);
    if (found.kind === "unknown") return undefined;
    if (found.kind === "missing" || found.kind === "closed") {
      const rest = p.resolve(next, ...queue);
      // A tool that tidies `missing/../x` to `x` before opening it reaches `x`: walk that once.
      if (rewalked || !queue.includes("..")) return rest;
      rewalked = true;
      at = p.parse(rest).root;
      queue.splice(0, queue.length, ...rest.slice(at.length).split(/[\\/]/));
      continue;
    }
    if (found.kind === "entry") {
      at = next;
      continue;
    }
    if (++links > MAX_LINKS) return undefined;
    const target = walker.win ? plainWindows(found.target) : found.target;
    if (p.isAbsolute(target)) {
      const root = p.parse(target).root;
      if (walker.win && root !== p.parse(at).root) return p.resolve(target, ...queue);
      at = root;
      queue.unshift(...target.slice(root.length).split(/[\\/]/));
    } else {
      queue.unshift(...target.split(/[\\/]/));
    }
  }
  return at;
}

/**
 * Where `target` leads on disk (`walkTo`), from the path it names: its start as the shell
 * expands it (`~`, `$HOME`, the current folder), then each part as written, `..` included.
 */
function realTarget(target: string, ctx: PathContext, walker: Walker): string | undefined {
  const raw = target.trim().replace(/^["']|["']$/g, "");
  const parts = raw.split(/[\\/]/);
  const up = parts.indexOf("..");
  if (up < 0) return walkTo(resolveAgainst(target, ctx), walker);
  const lead = parts.slice(0, up).join("/") || (/^[\\/]/.test(raw) ? "/" : ".");
  const start = resolveAgainst(lead, ctx);
  return walkTo([start, ...parts.slice(up)].join(walker.win ? "\\" : "/"), walker);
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
 * names fold), marked; undefined when one of them can't be walked within the limits.
 */
function realContext(ctx: PathContext, folds: boolean, disk: DiskReading): RealContext | undefined {
  if (disk.contexts.has(ctx)) return disk.contexts.get(ctx);
  const given = givenRoots(ctx);
  const home = ctx.codedenHome as string;
  const walker = walkerFor(ctx, [...given, home], disk);
  let unfinished = false;
  const real = (value: string) => {
    const at = walkTo(value, walker);
    if (at === undefined) unfinished = true;
    const led = at ?? value;
    return folds ? foldName(led) : led;
  };
  const made = folds ? mapped(ctx, real, REAL, FOLDED) : mapped(ctx, real, REAL);
  const homeLed = walkTo(home, walker) ?? home;
  const roots = [...given, ...givenRoots(made), homeLed];
  const out = unfinished
    ? undefined
    : { ctx: made, roots, home: made.codedenHome as string, moved: homeLed !== home };
  disk.contexts.set(ctx, out);
  return out;
}

/**
 * The reading of `target` by real paths: undefined when it adds nothing (the context isn't this
 * machine's, the path is outside the followed folders, neither it nor CodeDen's home leads
 * anywhere else, or where it leads is unrelated to the home), `"unfinished"` when it can't be
 * walked within the limits, which asks.
 */
function realReading(
  target: string,
  ctx: PathContext,
  folds: boolean,
): { target: string; ctx: Marked } | "unfinished" | undefined {
  if (platformOf(ctx) !== process.platform) return undefined;
  const abs = resolveAgainst(target, ctx);
  if (isWin(ctx) && /^[\\/]{2}/.test(abs)) return undefined;
  const where = folds ? foldedContext(ctx) : ctx;
  if (!givenRoots(ctx).some((root) => isInside(abs, root, where))) return undefined;
  const disk = diskReading();
  const real = realContext(ctx, folds, disk);
  if (!real) return "unfinished";
  const led = realTarget(target, ctx, walkerFor(ctx, real.roots, disk));
  if (led === undefined) return "unfinished";
  if (led === abs && !real.moved) return undefined;
  const compared = folds ? foldName(led) : led;
  return related(compared, real.home) ? { target: compared, ctx: real.ctx } : undefined;
}
