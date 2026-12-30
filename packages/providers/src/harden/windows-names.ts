import { isWin, type PathContext, pathApi, resolveAgainst } from "../policy/paths";
import { foldName } from "./name-fold";

/**
 * Paths the classifier guards, in the other ways Windows lets a program name them (§11.2). This
 * module is CodeHarden's; `./file-system-names` calls it for a Windows context, and it can only
 * find more:
 *
 * - `\\?\C:\…`, `\\.\C:\…`, `\??\C:\…` and `\\?\UNC\…` name the same file as `C:\…` (or `\\…`).
 * - `\\localhost\C$\…` (also `127.0.0.1`, `::1`) is the C: drive through this machine's own share.
 * - A trailing dot or space on a part is dropped by Windows (`.codeden.` is `.codeden`).
 * - A part with `~` and a digit may be a short name (`CODEDE~1`): it may name any folder whose
 *   name starts with the same letters.
 *
 * A path in one of these forms is read in its plain form as well; one that is CodeDen's home, or a
 * folder on the way to it, in such a form counts as reaching it.
 */

/** Marks a context this reading made, which is not read again. */
const WINDOWS = Symbol("read in its plain Windows form");

type Marked = PathContext & { [WINDOWS]?: true };

/** A part that may be a short name: `~` and a digit (`PROGRA~1`, `CODEDE~1.TXT`). */
const SHORT = /~\d/;
/** What a path's own form may hide: a device or share prefix, a trailing dot or space, a short name. */
const HIDES =
  /^(?:[\\/]{1,2}[?.][\\/]|[\\/]{1,2}[^\\/]+[\\/][a-z]\$|[\\/]{2}|\\\?\?\\)|[. ](?:[\\/]|["']?$)|~\d/i;

/**
 * A device or extended prefix: `\\?\`, `\\.\`, `\??\`, and `\?\` or `\.\`, which is what a POSIX
 * reading of the command leaves of the first two in double quotes (the shell isn't always known).
 */
const DEVICE = /^(?:[\\/]{1,2}[?.][\\/]|\\\?\?\\)/;

/** This machine's own names for a share prefix. */
const OWN_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\]|0:0:0:0:0:0:0:1)$/i;

/**
 * `value` with a device or extended prefix in its plain form (`\\?\C:\x` → `C:\x`,
 * `\\?\UNC\host\share` → `\\host\share`), and this machine's own drive share as the drive
 * (`\\localhost\C$\x` → `C:\x`).
 */
export function withoutPrefix(value: string): string {
  const device = DEVICE.exec(value)?.[0];
  let out = value;
  if (device !== undefined) {
    const rest = value.slice(device.length);
    if (/^UNC[\\/]/i.test(rest)) out = `\\\\${rest.slice(4)}`;
    // A drive alone is its top folder here (`\\?\C:` is `C:\`), not where the shell is on it.
    else if (/^[a-z]:/i.test(rest)) out = /^[a-z]:$/i.test(rest) ? `${rest}\\` : rest;
  }
  // One slash too: what a POSIX reading leaves of `"\\localhost\C$"` (see `DEVICE`).
  const share = /^[\\/]{1,2}([^\\/]+)[\\/]([a-z])\$(?=[\\/]|$)/i.exec(out);
  if (share && OWN_HOST.test(share[1] as string)) {
    out = `${(share[2] as string).toUpperCase()}:${out.slice(share[0].length) || "\\"}`;
  }
  return out;
}

/**
 * `part` without the dots and spaces Windows drops from its end (not `.` or `..`). Scanned from
 * the end once: a pattern like `[. ]+$` starts over at every dot or space that isn't the end,
 * which takes time with the square of the part's length.
 */
function trimmedPart(part: string): string {
  if (part === "." || part === "..") return part;
  let end = part.length;
  while (end > 0 && (part[end - 1] === "." || part[end - 1] === " ")) end -= 1;
  return part.slice(0, end);
}

/** `value` with the trailing dots and spaces Windows drops from each part. */
export function withoutTrailing(value: string): string {
  return value
    .split(/([\\/])/)
    .map((part) => (part === "\\" || part === "/" ? part : trimmedPart(part)))
    .join("");
}

/** A long name as its short name would start: upper case, without spaces or dots. */
const shortStem = (name: string) => name.replace(/[. ]/g, "").toUpperCase();

/**
 * True when `part` may be the short name of `name`: the letters before its `~` start `name`'s
 * stem, or, in the form with a hash (`CO1A2B~1`), its first one or two letters do.
 */
function mayBeShortFor(part: string, name: string): boolean {
  const before = (part.split("~")[0] ?? "").toUpperCase();
  const stem = shortStem(name);
  if (before && stem.startsWith(before)) return true;
  const hashed = /^(.{1,2})[0-9A-F]{4}$/i.exec(before);
  return hashed !== null && stem.startsWith((hashed[1] as string).toUpperCase());
}

/** The parts of an absolute Windows path, the drive or share first, compared folded. */
function partsOf(abs: string): string[] {
  return abs.split(/[\\/]+/).filter(Boolean);
}

/**
 * Where `abs` may lead in place of CodeDen's home `homeParts`: `"on the way"` when it may be the
 * home or a folder above it, the path with the home's own parts in place of its short names when
 * it may be inside the home, or undefined when it can't be either.
 */
function againstHome(abs: string, homeParts: string[]): "on the way" | string | undefined {
  const parts = partsOf(abs);
  for (let i = 0; i < Math.min(parts.length, homeParts.length); i += 1) {
    const part = parts[i] as string;
    const name = homeParts[i] as string;
    const same =
      foldName(part) === foldName(name) || (SHORT.test(part) && mayBeShortFor(part, name));
    if (!same) return undefined;
  }
  if (parts.length <= homeParts.length) return "on the way";
  return [...homeParts, ...parts.slice(homeParts.length)].join("\\");
}

/**
 * True when `check` finds `target` in its plain Windows form (see the module's comment), or the
 * target in such a form may be CodeDen's home or a folder on the way to it. False for a context
 * that isn't a Windows one, a target in its plain form already, or a context this reading made.
 */
export function inWindowsForms(
  target: string,
  ctx: PathContext,
  check: (target: string, ctx: PathContext) => boolean,
): boolean {
  const home = ctx.codedenHome;
  if (!home || !isWin(ctx) || (ctx as Marked)[WINDOWS] || !HIDES.test(target)) return false;
  const raw = target.trim().replace(/^["']|["']$/g, "");
  const plain = withoutTrailing(withoutPrefix(raw));
  const short = partsOf(plain).some((part) => SHORT.test(part));
  if (plain === raw && !short) return false;
  const p = pathApi(ctx);
  const abs = resolveAgainst(plain, ctx);
  const homeParts = partsOf(p.resolve(home));
  const led = againstHome(abs, homeParts);
  if (led === "on the way") return true;
  const marked: Marked = { ...ctx };
  Object.defineProperty(marked, WINDOWS, { value: true, enumerable: true });
  return check(led ?? abs, marked);
}
