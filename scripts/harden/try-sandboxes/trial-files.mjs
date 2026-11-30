// The trial's folder: its home, a private git configuration, a local bare repository that stands
// in for `github.com/acme/widgets`, a clone of it as the project, and a private PATH. Made on the
// first run and kept; nothing here reads the person's own git configuration or credentials.
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { trialPathDirs, writeTrialShell } from "./trial-shell.mjs";

/** The repository the bare one stands in for. */
export const TRIAL_REMOTE = "https://github.com/acme/widgets.git";

/**
 * The trial's folder: `.codeden-dev/try-sandboxes` in the checkout, or `TRY_SANDBOXES_DIR` when
 * it is set (for a checkout that is itself inside a real home, such as a session's worktree in
 * `~/.codeharden/wt/`, where the home guard refuses the default). Either is checked by the guard.
 */
export function trialRoot(repo, env = process.env) {
  const chosen = env.TRY_SANDBOXES_DIR;
  return chosen ? resolve(chosen) : join(repo, ".codeden-dev", "try-sandboxes");
}

/** The trial's paths under its root. */
export function trialPaths(root) {
  return {
    root,
    home: join(root, "home"),
    /** The "user home" the server and its runner see (provider config files, `HOME`). */
    user: join(root, "user"),
    projects: join(root, "projects"),
    project: join(root, "projects", "widgets"),
    bare: join(root, "origin", "widgets.git"),
    gitconfig: join(root, "gitconfig"),
    bin: join(root, "bin"),
    /** Shims that make credentialed tools say they aren't available (`trial-shell.mjs`). */
    shims: join(root, "shims"),
    /** The shell terminals, dev previews and setup commands run (`trial-shell.mjs`). */
    shell: join(root, "shell", "trial-shell"),
    control: join(root, "control.json"),
  };
}

/** The only programs on the server's PATH (beside the system's own folders). */
const TOOLS = ["git", "node", "npm", "npx", "pnpm", "corepack"];

/**
 * The environment of the trial's server and runner: the person's, without anything that signs
 * in somewhere (tokens, keys, the ssh agent, git's own variables), with git pointed at the private
 * configuration only (no system file, no credential helper, no prompt), the trial's user home,
 * and a PATH with only the tools above (no `gh`, `vercel` or `docker`; shims in front make those
 * say so), and the trial's own shell for terminals, dev previews and setup commands (never a
 * login shell, `trial-shell.mjs`). npm's update check and corepack's downloads are off.
 */
export function trialEnv(paths, base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (/^(?:GIT_|CODEDEN_|GH_|GITHUB_|VERCEL)/.test(key)) continue;
    if (/(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|_KEY|AUTH_SOCK)$/i.test(key)) continue;
    env[key] = value;
  }
  const posix = process.platform !== "win32";
  return {
    ...env,
    HOME: paths.user,
    USERPROFILE: paths.user,
    PATH: posix ? trialPathDirs(paths).join(delimiter) : (base.PATH ?? ""),
    // Terminals, dev previews and setup commands: the trial's shell, never a login shell (T2).
    ...(posix ? { SHELL: paths.shell } : {}),
    GIT_CONFIG_GLOBAL: paths.gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    NPM_CONFIG_UPDATE_NOTIFIER: "false",
    NO_UPDATE_NOTIFIER: "1",
    COREPACK_ENABLE_NETWORK: "0",
    COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  };
}

/** `name` on the person's PATH, or null. */
function onPath(name, pathVar) {
  for (const dir of (pathVar ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not here.
    }
  }
  return null;
}

/** The private PATH folder: a link per tool found (node is this one). */
function makeBin(paths) {
  if (process.platform === "win32") return;
  rmSync(paths.bin, { recursive: true, force: true });
  mkdirSync(paths.bin, { recursive: true });
  for (const name of TOOLS) {
    const found = name === "node" ? process.execPath : onPath(name, process.env.PATH);
    if (found) symlinkSync(found, join(paths.bin, name));
  }
}

/** The private git configuration: an identity, no credential helper, GitHub only as the bare repo. */
function writeGitconfig(paths) {
  const text = [
    "# The trial's own git configuration (scripts/harden/try-sandboxes). Never the person's.",
    "[user]",
    "\tname = Trial User",
    "\temail = trial@example.invalid",
    "[init]",
    "\tdefaultBranch = main",
    "[credential]",
    "\thelper =",
    // The stand-in for the repository; any other GitHub address goes nowhere (no network).
    `[url "${paths.bare}"]`,
    `\tinsteadOf = ${TRIAL_REMOTE}`,
    '[url "file:///trial-has-no-network/"]',
    "\tinsteadOf = https://github.com/",
    "\tinsteadOf = git@github.com:",
    "\tinsteadOf = ssh://git@github.com/",
    "",
  ].join("\n");
  writeFileSync(paths.gitconfig, text);
}

const APP_FILES = {
  "package.json": `${JSON.stringify({ name: "widgets", private: true, scripts: { dev: "node server.js" } }, null, 2)}\n`,
  "server.js": [
    "// A page on $PORT with plain Node: the trial's dev preview needs no install.",
    'const http = require("node:http");',
    "const port = Number(process.env.PORT) || 3000;",
    'const host = process.env.HOST || "127.0.0.1";',
    "http",
    "  .createServer((_req, res) => {",
    '    res.setHeader("content-type", "text/html; charset=utf-8");',
    '    res.end("<!doctype html><title>widgets</title><h1>widgets</h1><p>The trial app, on port " + port + ".</p>");',
    "  })",
    '  .listen(port, host, () => console.log("widgets: http://" + host + ":" + port));',
    "",
  ].join("\n"),
  "README.md":
    "# widgets\n\nA small app for the sandbox trial. `npm run dev` serves a page on `$PORT` with plain Node.\n",
};

/** Make whatever the folder lacks; returns what was made, in words. */
export function prepareTrial(paths, env) {
  const made = [];
  for (const dir of [paths.root, paths.home, paths.user, paths.projects]) {
    mkdirSync(dir, { recursive: true });
  }
  writeGitconfig(paths);
  makeBin(paths);
  writeTrialShell(paths);
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8", windowsHide: true, stdio: "pipe" });
  if (!existsSync(paths.bare)) {
    mkdirSync(paths.bare, { recursive: true });
    git(paths.bare, "init", "-q", "--bare", "-b", "main");
    const seed = join(paths.root, "seed");
    rmSync(seed, { recursive: true, force: true });
    mkdirSync(seed);
    git(seed, "init", "-q", "-b", "main");
    for (const [name, text] of Object.entries(APP_FILES)) writeFileSync(join(seed, name), text);
    git(seed, "add", "-A");
    git(seed, "commit", "-q", "-m", "A small app for the trial");
    git(seed, "push", "-q", paths.bare, "main");
    rmSync(seed, { recursive: true, force: true });
    made.push(`a bare repository standing in for ${TRIAL_REMOTE}: ${paths.bare}`);
  }
  if (!existsSync(paths.project)) {
    // Through the `insteadOf` above: the clone's origin reads as GitHub, its objects are local.
    git(paths.projects, "clone", "-q", TRIAL_REMOTE, paths.project);
    made.push(`its clone, the project folder: ${paths.project}`);
  }
  return made;
}
