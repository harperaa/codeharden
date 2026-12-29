import { realpathSync } from "node:fs";
import type { SessionOptions } from "@codeden/contracts";
import type { PathContext } from "../policy/paths";

/**
 * The session's own temp folder in the permission rules (#235). This module is CodeHarden's.
 *
 * Upstream's rules let an agent write anywhere in the system temp folders (`/tmp`, `$TMPDIR`,
 * `%TEMP%`) without asking. CodeHarden keeps every command inside the session's own folders: the
 * runner gives each session a temp folder of its own (`SessionOptions.hardenTempDir`, made by
 * `apps/runner/src/harden/session-temp.ts`) and points the agent's `TMPDIR`, `TMP` and `TEMP` at it,
 * so `mktemp` and the tools' own temp files land there. Here that folder becomes the only temp
 * folder the rules know (`PathContext.sessionTemp`, read by `policy/paths`' `tempRootsOf` in one
 * line): `$TMPDIR` names it, and writing there runs freely. The system temp folders are then
 * outside the worktree like any other folder: an explicit write there (`> /tmp/x`, `cp a /tmp`,
 * `mkdir /tmp/x`, `git worktree add /tmp/x`) asks, at Full too; reading there is unchanged.
 * A session opened without one (an older runner) keeps upstream's rule.
 */

/**
 * macOS links `/tmp` and `/var` into `/private`, so a folder there is named both ways: the runner
 * gives the real path, and an agent may type either.
 */
const PRIVATE_LINKS = ["/tmp/", "/var/"];

/** Each name of `dir`: as given, its real path, and on macOS with and without `/private`. */
function namesOf(dir: string, platform: NodeJS.Platform): string[] {
  const names = [dir];
  try {
    names.push(realpathSync.native(dir));
  } catch {
    // Not there (yet): the names it is given by are the ones it has.
  }
  if (platform === "darwin") {
    for (const name of [...names]) {
      for (const link of PRIVATE_LINKS) {
        if (name.startsWith(`/private${link}`)) names.push(name.slice("/private".length));
        else if (name.startsWith(link)) names.push(`/private${name}`);
      }
    }
  }
  return [...new Set(names)];
}

/**
 * The context's `sessionTemp` for a session's options: its own temp folder by each of its names,
 * or nothing when the runner gave it none.
 */
export function sessionTempContext(
  opts: Pick<SessionOptions, "hardenTempDir">,
  platform: NodeJS.Platform = process.platform,
): Pick<PathContext, "sessionTemp"> {
  const dir = opts.hardenTempDir;
  return dir ? { sessionTemp: namesOf(dir, platform) } : {};
}

/**
 * The session's own temp folder, when it has one: then the only temp root the rules use (the
 * first name is the one `$TMPDIR` holds). Undefined: the context's own temp roots, as upstream.
 */
export function ownTempRoots(ctx: PathContext): readonly string[] | undefined {
  return ctx.sessionTemp?.length ? ctx.sessionTemp : undefined;
}
