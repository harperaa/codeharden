import { HARDEN_SESSION_TEMP_PREFIX } from "@codeden/contracts";
import {
  isInside,
  isSecretPath,
  isTempRoot,
  type PathContext,
  pathApi,
  resolveAgainst,
  tempRootsOf,
} from "../policy/paths";
import { braceAlternatives } from "../policy/secrets";
import { whereItLeads } from "./file-system-names";
import { ownTempRoots } from "./session-temp";

/**
 * The system temp folders (`/tmp`, `%TEMP%`) beside a session's own (#235). This module is
 * CodeHarden's.
 *
 * A session has a temp folder of its own (`./session-temp`) and is told to use it, so the system's
 * are outside its worktree. Writing there is harmless all the same, as upstream reads it, so it is
 * an ordinary risk: Auto asks, Full doesn't. What upstream asks about there keeps asking (a secrets
 * file), and so do another session's own temp folder, the temp files the app itself keeps there,
 * and a path that leads out of the temp folder on disk.
 */

/** How the names of sessions' temp folders and of the app's own temp files start. */
const APP_NAMES = [
  HARDEN_SESSION_TEMP_PREFIX,
  ...["harden-", "codeden-", "codeharden-", "secure-foundation-", "connections-"],
];
/** A short name Windows gives a file (`HARDEN~1`): which one it is can't be told from it. */
const SHORT_NAME = /^[^~]{1,6}~\d/;
/** A pattern, or a brace expansion that wasn't followed (`{1..3}`); not `${X}`. */
const PATTERN = /[*?[]|(?<!\$)\{/;
/** The most names a brace expansion is followed to (`braceAlternatives`). */
const MAX_NAMES = 64;

/** `ctx` with the system's temp folders as its temp folders, or undefined without an own one. */
const systemContext = (ctx: PathContext): PathContext | undefined =>
  ownTempRoots(ctx) ? { ...ctx, sessionTemp: undefined } : undefined;

/** True when `target` is a system temp folder itself, for a session with one of its own. */
export function isSystemTempRoot(target: string, ctx: PathContext): boolean {
  const system = systemContext(ctx);
  // Resolved as the session's shell reads it: `$TMPDIR` is the session's own folder.
  return system !== undefined && isTempRoot(resolveAgainst(target, ctx), system);
}

/** True when `name` is another session's temp folder or the app's file, or may match one. */
function mayBeTheApps(name: string): boolean {
  const lower = name.toLowerCase();
  if (SHORT_NAME.test(lower) || APP_NAMES.some((start) => lower.startsWith(start))) return true;
  const at = lower.search(PATTERN);
  return at >= 0 && APP_NAMES.some((start) => start.startsWith(lower.slice(0, at)));
}

/** True when the absolute path `abs` is an ordinary place below one of `roots`. */
function below(abs: string, roots: readonly string[], system: PathContext): boolean {
  return roots.some((root) => {
    if (!isInside(abs, root, system)) return false;
    const parts = pathApi(system)
      .relative(root, abs)
      .split(/[\\/]+/);
    const [first = ""] = parts;
    // A pattern above the last name may go through a link.
    return first !== "" && !mayBeTheApps(first) && !parts.slice(0, -1).some((p) => PATTERN.test(p));
  });
}

/**
 * True when changing `target` only changes something in the system temp folders: below one of them
 * by its name and where it leads on disk, not a secrets file and none of the app's own.
 */
export function inSystemTemp(target: string, ctx: PathContext): boolean {
  const system = systemContext(ctx);
  if (!system) return false;
  const roots = tempRootsOf(system);
  const names = braceAlternatives(target);
  if (names.length >= MAX_NAMES) return false;
  return names.every((name) => {
    if (isSecretPath(name) || !below(resolveAgainst(name, ctx), roots, system)) return false;
    const led = whereItLeads(name, ctx);
    if (led === undefined) return false;
    const real = roots.flatMap((root) => whereItLeads(root, ctx) ?? []);
    return below(led, [...roots, ...real], system);
  });
}
