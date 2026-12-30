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
import { WILDCARD } from "../policy/wildcard";
import { ownTempRoots } from "./session-temp";

/**
 * The system temp folders (`/tmp`, `%TEMP%`) beside a session's own (#235). This module is
 * CodeHarden's.
 *
 * A session has a temp folder of its own (`./session-temp`) and is told to use it, so the system's
 * are outside its worktree. Writing there is harmless all the same, as upstream reads it, so it is
 * an ordinary risk: Auto asks, Full doesn't. What upstream asks about there keeps asking (a secrets
 * file), and so does another session's own temp folder.
 */

/** `ctx` with the system's temp folders as its temp folders, or undefined without an own one. */
const systemContext = (ctx: PathContext): PathContext | undefined =>
  ownTempRoots(ctx) ? { ...ctx, sessionTemp: undefined } : undefined;

/** True when `target` is a system temp folder itself, for a session with one of its own. */
export function isSystemTempRoot(target: string, ctx: PathContext): boolean {
  const system = systemContext(ctx);
  // Resolved as the session's shell reads it: `$TMPDIR` is the session's own folder.
  return system !== undefined && isTempRoot(resolveAgainst(target, ctx), system);
}

/** True when `name` is another session's temp folder, or a pattern that may match one. */
function mayBeSessions(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith(HARDEN_SESSION_TEMP_PREFIX)) return true;
  const at = lower.search(WILDCARD);
  if (at < 0) return false;
  const start = lower.slice(0, at);
  return (
    HARDEN_SESSION_TEMP_PREFIX.startsWith(start) || start.startsWith(HARDEN_SESSION_TEMP_PREFIX)
  );
}

/**
 * True when changing `target` only changes something in the system temp folders: below one of them,
 * not a secrets file and not another session's folder.
 */
export function inSystemTemp(target: string, ctx: PathContext): boolean {
  const system = systemContext(ctx);
  if (!system || isSecretPath(target)) return false;
  const abs = resolveAgainst(target, ctx);
  const p = pathApi(ctx);
  return tempRootsOf(system).some((root) => {
    if (!isInside(abs, root, system)) return false;
    const [first = ""] = p.relative(root, abs).split(/[\\/]+/);
    return first !== "" && !mayBeSessions(first);
  });
}
