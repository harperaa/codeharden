// The trial's home must never be a real install's: it holds a scripted keychain, a fake GitHub
// sign-in and fake sandboxes, and a server over a real home would write into the real data.
// Pure, so `home-guard.test.mjs` checks it with folders of its own.
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

/** The path as the file system names it: links followed, up to the first part that exists. */
function realPath(path, realpath) {
  const absolute = resolve(path);
  try {
    return realpath(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(realPath(parent, realpath), basename(absolute));
  }
}

/**
 * Why the trial may not use `home`, or null when it may. Refused: the user's real home of this
 * product or of upstream (`protectedDirs`, e.g. `.codeharden` and `.codeden` in `userHome`), any
 * folder inside either, and a `CODEDEN_HOME` set to one of them. Links are followed, and case is
 * ignored where the file system ignores it (macOS, Windows).
 *
 * @param {{
 *   home: string;
 *   envHome?: string | undefined;
 *   userHome: string;
 *   protectedDirs: readonly string[];
 *   platform?: NodeJS.Platform;
 *   realpath?: (path: string) => string;
 * }} opts
 * @returns {string | null}
 */
export function trialHomeRefusal(opts) {
  const platform = opts.platform ?? process.platform;
  const realpath = opts.realpath ?? ((p) => realpathSync.native(p));
  const fold = platform === "darwin" || platform === "win32";
  const comparable = (path) => {
    const real = realPath(path, realpath);
    return fold ? real.toLowerCase() : real;
  };
  const roots = opts.protectedDirs.map((dir) => {
    const path = join(opts.userHome, dir);
    return { shown: path, real: comparable(path) };
  });
  const covering = (path) => {
    const real = comparable(path);
    return roots.find((root) => real === root.real || real.startsWith(`${root.real}${sep}`));
  };
  const home = covering(opts.home);
  if (home) {
    return `the trial's home ${resolve(opts.home)} is (or is inside) the real home ${home.shown}; the trial never runs over a real install's data`;
  }
  if (opts.envHome) {
    const env = covering(opts.envHome);
    if (env) {
      return `CODEDEN_HOME is set to the real home ${env.shown} (or inside it); unset it before a trial`;
    }
  }
  return null;
}
