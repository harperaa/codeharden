// The trial's shell and its shims (the second verification, T2). A terminal of the app starts the
// person's `$SHELL` as a login shell on macOS, whose system start-up files (`/etc/zprofile`) put
// `/usr/local/bin` and Homebrew's folders back on the PATH, so the real `gh` was found there.
// In the trial, `SHELL` is this wrapper instead: not a login shell (its name isn't one the app
// starts with `-l`), no start-up file read, and the trial's private PATH with a folder of shims in
// front that make every credentialed command line tool say it isn't available. Terminals, dev
// previews and setup commands all run through it or under that PATH. Product code is unchanged.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Command line tools that use a sign-in of the person's own: never reachable in the trial. */
export const CREDENTIALED_TOOLS = [
  "gh",
  "vercel",
  "docker",
  "aws",
  "gcloud",
  "az",
  "doppler",
  "clerk",
  "op",
  "heroku",
  "fly",
  "flyctl",
  "netlify",
  "wrangler",
  "firebase",
  "supabase",
];

/** What a shim prints (to stderr) before it exits with 1. */
export const shimMessage = (name) =>
  `${name}: not available in the trial (it would use your own sign-in); the trial has only git and Node's tools.`;

/** The system's own folders, after the trial's (no `/usr/local/bin`, no Homebrew). */
export const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/** The trial's PATH: the shims first, then its tools, then the system's own folders. */
export function trialPathDirs(paths) {
  return [paths.shims, paths.bin, ...SYSTEM_DIRS];
}

const quote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;

/** Write the shims and the shell wrapper (POSIX systems only); safe to run twice. */
export function writeTrialShell(paths) {
  if (process.platform === "win32") return;
  rmSync(paths.shims, { recursive: true, force: true });
  mkdirSync(paths.shims, { recursive: true });
  for (const name of CREDENTIALED_TOOLS) {
    const file = join(paths.shims, name);
    writeFileSync(file, `#!/bin/sh\necho ${quote(shimMessage(name))} >&2\nexit 1\n`);
    chmodSync(file, 0o755);
  }
  mkdirSync(dirname(paths.shell), { recursive: true });
  const text = [
    "#!/bin/sh",
    "# The sandbox trial's shell (scripts/harden/try-sandboxes/trial-shell.mjs): no login shell, no",
    "# start-up file, the trial's private PATH with its shims in front.",
    `PATH=${quote(trialPathDirs(paths).join(":"))}`,
    "export PATH",
    "PS1='trial \\W \\$ '",
    "export PS1",
    "unset ENV BASH_ENV ZDOTDIR",
    // macOS's bash otherwise opens every terminal with a note that the default shell is zsh.
    "BASH_SILENCE_DEPRECATION_WARNING=1",
    "export BASH_SILENCE_DEPRECATION_WARNING",
    'if [ -x /bin/bash ]; then exec /bin/bash --noprofile --norc "$@"; fi',
    'exec /bin/sh "$@"',
    "",
  ].join("\n");
  writeFileSync(paths.shell, text);
  chmodSync(paths.shell, 0o755);
}
