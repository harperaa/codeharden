import {
  hereLength,
  homeOf,
  isInside,
  isInWorkspace,
  isWin,
  type PathContext,
  pathApi,
  resolveAgainst,
  samePath,
} from "../policy/paths";
import { touchesProviderLogin } from "../policy/provider-logins";
import { WILDCARD, wildcardPattern } from "../policy/wildcard";

/**
 * Sign-ins an agent never has a reason to touch (§11.2). This module is CodeHarden's: reading or
 * changing an agent CLI's login (`../policy/provider-logins`), and changing one of the user's own
 * below, is refused at every level with a message that says what to do instead
 * (`./home-refusal`), so nobody is asked and the work goes on. Reading the user's own keeps
 * upstream's rule. A file of the project with such a name (`.claude/oauth-notes.md` in the
 * worktree) is the project's, and keeps upstream's rule too.
 */

/** The user's own sign-in files, by their place in the home. */
const USER_FILES = [
  [".netrc"],
  ["_netrc"],
  [".git-credentials"],
  [".config", "git", "credentials"],
  [".npmrc"],
  [".pypirc"],
  [".aws", "credentials"],
  [".docker", "config.json"],
  [".kube", "config"],
];
/** Files in `~/.ssh` that hold no key. */
const SSH_OPEN = /^(?:config|known_hosts(?:\.old)?|.*\.pub)$/i;

/** True when `target` is one of the project's own files, whatever its name. */
export function isProjectFile(target: string, ctx: PathContext): boolean {
  const value = target.trim().replace(/^["']/, "");
  // `$CODEX_HOME/auth.json` is not a path in the current folder.
  if (/^[$%]/.test(value) && hereLength(value, ctx) === 0) return false;
  return isInWorkspace(target, ctx);
}

/** True when changing `target` changes one of the user's own sign-in files, or their folder. */
function touchesUserLogin(target: string, ctx: PathContext): boolean {
  const home = homeOf(ctx);
  if (!home) return false;
  const p = pathApi(ctx);
  const abs = resolveAgainst(target, ctx);
  const files = USER_FILES.map((parts) => p.join(home, ...parts));
  if (isInside(abs, p.join(home, ".gnupg"), ctx)) return true;
  if (WILDCARD.test(target)) {
    const slashes = (value: string) => value.replace(/\\/g, "/");
    const pattern = wildcardPattern(slashes(abs), isWin(ctx));
    const keys = [p.join(home, ".ssh", "id_rsa"), p.join(home, ".ssh", "id_ed25519")];
    return pattern !== undefined && [...files, ...keys].some((f) => pattern.test(slashes(f)));
  }
  if (files.some((file) => samePath(file, abs, ctx))) return true;
  const ssh = p.join(home, ".ssh");
  return isInside(abs, ssh, ctx) && !SSH_OPEN.test(p.basename(abs));
}

/** True when changing `target` changes an agent CLI's or the user's own sign-in. */
export function changesLogin(target: string, ctx: PathContext): boolean {
  if (!target.trim() || isProjectFile(target, ctx)) return false;
  return touchesProviderLogin(target, ctx) || touchesUserLogin(target, ctx);
}
