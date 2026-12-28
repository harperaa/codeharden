import type path from "node:path";
import { currentJudgement, spendExtra } from "../policy/harden-scan";
import { type Look, look, type NoAnswer } from "./disk-looks";

/**
 * Walking a path on disk the way the file system resolves it, a part at a time, for the reading
 * by real paths (`./file-system-names`, §11.2). This module is CodeHarden's.
 *
 * Each walk is bounded: `MAX_STEPS` parts and `MAX_LINKS` links, each look counted against the
 * judgement's work limit (`spend`), and the parts kept on a stack, so a path of any length is
 * walked in time that grows with its length. A walk that can't be finished says why
 * (`Unfinished`), and the judgement asks with that reason.
 */

/** Parts of one path walked at most, the parts links add included. */
export const MAX_STEPS = 128;
/** Links followed for one path at most (the systems' own limits are 32 to 40). */
export const MAX_LINKS = 32;
/** What one look on disk counts against the extra readings' limit (`spendExtra`). */
const LOOK_COST = 160;

/** Why a walk couldn't be finished, as the reason of the judgement's ask. */
export interface Unfinished {
  unfinished: string;
}

const TOO_MANY_PARTS: Unfinished = {
  unfinished: `Names a path too involved to check: it takes more than ${MAX_STEPS} parts to follow`,
};
const TOO_MANY_LINKS: Unfinished = {
  unfinished: `Names a path too involved to check: it leads through more than ${MAX_LINKS} links, or round a loop of them`,
};
/** Why a walk stopped at a look without an answer (`why`), and where looks stopped answering. */
function noAnswer(why: NoAnswer, folder: string | undefined): Unfinished {
  const start = "Names a path that may lead into CodeDen's home, and";
  if (why === "failed") return { unfinished: `${start} a look on disk failed` };
  if (why === "slow") {
    const where = folder ? ` at ${folder}` : "";
    return { unfinished: `${start} a look on disk${where} didn't answer in time` };
  }
  return {
    unfinished: folder
      ? `${start} looks on disk at ${folder} are paused because they stopped answering; paths there ask until they answer again`
      : `${start} looks on disk are paused because they stopped answering; paths like it ask until they answer again`,
  };
}

/** True for a walk that couldn't be finished. */
export const isUnfinished = (led: unknown): led is Unfinished =>
  typeof led === "object" && led !== null && "unfinished" in led;

/** Folders that are network or automount locations wherever they are: never looked at. */
const NETWORK_POSIX = /^\/(?:net|Network|afs)(?:\/|$)/;
const NETWORK_DARWIN = /^\/(?:home|System\/Volumes\/Data\/home)(?:\/|$)/;

/**
 * What one judgement found on disk: each look, and a walker for each set of followed folders
 * (which keeps its walks). A command's words are checked many times over (each check, each way
 * the command is read), so each is walked once.
 */
export interface DiskReading {
  judgement: number | undefined;
  looks: Map<string, Look>;
  /** By the followed folders and how they are compared (`Walker.key`). */
  walkers: Map<string, Walker>;
  /** What each check found for each path, by context (`./file-system-names`). */
  found: WeakMap<object, Map<unknown, Map<string, boolean>>>;
}

let kept: DiskReading | undefined;

/** The disk reading of the current judgement; a new one outside a judgement. */
export function diskReading(): DiskReading {
  const judgement = currentJudgement();
  if (judgement !== undefined && kept?.judgement === judgement) return kept;
  const made: DiskReading = {
    judgement,
    looks: new Map(),
    walkers: new Map(),
    found: new WeakMap(),
  };
  if (judgement !== undefined) kept = made;
  return made;
}

/** How to walk paths for one context in one judgement. */
export interface Walker {
  p: path.PlatformPath;
  win: boolean;
  darwin: boolean;
  /** True when a path may be looked at: inside or above a followed folder, not a network one. */
  followed: (at: string) => boolean;
  disk: DiskReading;
  /** The followed folders and how they are compared, as one key for the judgement's memos. */
  key: string;
  /** Where each path walked so far leads. */
  walks: Map<string, string | Unfinished>;
}

function looked(walker: Walker, at: string): Look {
  const known = walker.disk.looks.get(at);
  if (known) return known;
  spendExtra(LOOK_COST);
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
 * there, the rest is read as written. `Unfinished` when it takes more than `MAX_STEPS` parts or
 * `MAX_LINKS` links, or a look gets no answer. Each path is walked once in a judgement.
 */
export function walkTo(abs: string, walker: Walker): string | Unfinished {
  const { walks } = walker;
  const known = walks.get(abs);
  if (known !== undefined) return known;
  // Counted as read: a command's words are walked one after another.
  spendExtra(abs.length);
  const led = walkFresh(abs, walker);
  walks.set(abs, led);
  return led;
}

/** Puts the parts of `value` on `stack`, its first part last (taken first). */
function pushParts(stack: string[], value: string): void {
  const parts = value.split(/[\\/]/);
  for (let i = parts.length - 1; i >= 0; i -= 1) stack.push(parts[i] as string);
}

function walkFresh(abs: string, walker: Walker): string | Unfinished {
  const { p } = walker;
  const sep = walker.win ? "\\" : "/";
  const top = p.parse(abs).root;
  let at = top;
  /** The parts still to walk, the next one last. */
  const stack: string[] = [];
  pushParts(stack, abs.slice(top.length));
  /** The parts left, as one relative path (read once, when the walk ends). */
  const rest = () =>
    stack
      .filter((part) => part !== "")
      .reverse()
      .join(sep);
  let steps = 0;
  let links = 0;
  let rewalked = false;
  while (stack.length > 0) {
    const part = stack.pop() as string;
    if (part === "" || part === ".") continue;
    if (++steps > MAX_STEPS) return TOO_MANY_PARTS;
    if (part === "..") {
      at = p.dirname(at);
      continue;
    }
    const next = p.join(at, part);
    if (network(next, walker) || !walker.followed(next)) return p.resolve(next, rest());
    const found = tooLongForAName(part, walker) ? MISSING : looked(walker, next);
    if (found.kind === "unknown") return noAnswer(found.why, found.folder);
    if (found.kind === "missing" || found.kind === "closed") {
      const resolved = p.resolve(next, rest());
      // A tool that tidies `missing/../x` to `x` before opening it reaches `x`: walk that once.
      if (rewalked || !stack.includes("..")) return resolved;
      rewalked = true;
      at = p.parse(resolved).root;
      stack.length = 0;
      pushParts(stack, resolved.slice(at.length));
      continue;
    }
    if (found.kind === "entry") {
      at = next;
      continue;
    }
    if (++links > MAX_LINKS) return TOO_MANY_LINKS;
    const target = walker.win ? plainWindows(found.target) : found.target;
    if (p.isAbsolute(target)) {
      const root = p.parse(target).root;
      if (walker.win && root !== p.parse(at).root) return p.resolve(target, rest());
      at = root;
      pushParts(stack, target.slice(root.length));
    } else {
      pushParts(stack, target);
    }
  }
  return at;
}
