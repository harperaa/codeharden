import type { RiskAssessment } from "../policy/assessment";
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
 * (`./home-refusal`), so nobody is asked and the work goes on. Setting the user's own up
 * (`SETS_UP`) asks, and reading them keeps upstream's rule. A file of the project with such a name
 * (`.claude/oauth-notes.md` in the worktree) is the project's, and keeps upstream's rule too.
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

/**
 * True when changing `target` changes an agent CLI's sign-in or the user's own. Setting the user's
 * own up (`ctx.settingUp`) isn't a change to one.
 */
export function changesLogin(target: string, ctx: PathContext): boolean {
  if (!target.trim() || isProjectFile(target, ctx)) return false;
  return touchesProviderLogin(target, ctx) || (!ctx.settingUp && touchesUserLogin(target, ctx));
}

/**
 * Commands that make a sign-in's folder or file, set who may read it or put one in its place
 * (`mkdir -p ~/.ssh`, `chmod 600 ~/.ssh/id_x`, `ssh-keygen -f ~/.ssh/new`, `cp .npmrc ~/.npmrc`):
 * setting SSH or npm up is the user's to allow, so it asks as any path outside the worktree does.
 */
const SETS_UP = new Set([
  ...["mkdir", "md", "touch", "new-item", "ni", "chmod", "chown", "chgrp", "ssh-keygen"],
  ...["cp", "mv", "copy", "move", "copy-item", "move-item", "install"],
]);

/** `risk`, or `again` (the verdict with `settingUp`) when it refuses what `bin` sets up. */
export function setUpOrRefused(
  bin: string,
  risk: RiskAssessment,
  again: () => RiskAssessment,
): RiskAssessment {
  return risk.risky && risk.login && SETS_UP.has(bin) ? again() : risk;
}

/** The user's folders that a sign-in file of `USER_FILES` is in: `~/.aws`, `~/.docker`, `~/.kube`. */
const USER_FOLDERS = USER_FILES.filter((parts) => parts.length === 2).map(
  ([folder]) => folder ?? "",
);

/** True when deleting `target` deletes a folder of the home that holds a sign-in of the user's. */
export function holdsUserLogin(target: string, ctx: PathContext): boolean {
  const home = homeOf(ctx);
  if (!home || ctx.settingUp || isProjectFile(target, ctx)) return false;
  const abs = resolveAgainst(target, ctx);
  const folders = USER_FOLDERS.map((folder) => pathApi(ctx).join(home, folder));
  if (!WILDCARD.test(target)) return folders.some((folder) => samePath(folder, abs, ctx));
  const slashes = (value: string) => value.replace(/\\/g, "/");
  const pattern = wildcardPattern(slashes(abs), isWin(ctx));
  return pattern !== undefined && folders.some((folder) => pattern.test(slashes(folder)));
}

/** The refusal of a delete that takes a sign-in with it. */
export const deletedLogin = (reason: string): RiskAssessment => ({
  risky: true,
  action: "outside_worktree",
  reason,
  always: true,
  login: true,
});

/** Tests of `find` that pick files by more than what they are. */
const PICKS = /^-(?:i?name|i?path|i?wholename|i?regex|newer\w*|[acm](?:time|min)|size|empty)$/;

/**
 * `ctx` for the folders a search that deletes looks through: one that picks files by name, age or
 * size (every `fd`) may leave a sign-in there alone, so the folder is asked about, not refused.
 */
export function filteredSearch<C extends PathContext>(
  bin: string,
  args: readonly string[],
  ctx: C,
): C {
  return bin !== "find" || args.some((arg) => PICKS.test(arg)) ? { ...ctx, settingUp: true } : ctx;
}
