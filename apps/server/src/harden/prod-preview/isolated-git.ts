import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Exec, ExecResult } from "../../services/exec";

/**
 * Git for what Prod preview decides (`docs/codeharden-prod-preview.md`, "Where the base comes
 * from"): the head commit, the base, what changed, the commit's files and the build folder's
 * checkout. None of it runs in, or reads settings from, the session's worktree or the project's
 * repository, which an agent can change (an `insteadOf` that sends the app's own `ls-remote`
 * elsewhere, a replace ref that makes `diff` see another tree, a `core.sshCommand` or a
 * credential helper that would run as the app).
 *
 * Every call runs in a repository the server made itself, in a folder of its own inside the
 * app's home (mode 0700), with an environment of its own: nothing inherited but `PATH`, no
 * system or global git configuration, no replace objects, no hooks, no file-system monitor,
 * only the https and local-path transports, no prompt, and no credential helper but the app's
 * own GitHub sign-in, for github.com over https. The worktree is only ever a place objects are
 * fetched from by their id: git checks every object it receives against its id, so what comes
 * back is what the id names, whatever that repository's settings say.
 */

/** The folder in the app's home that holds the checks' repositories, one per check. */
export const CHECKS_DIR = "harden-prod-preview-checks";

/** Settings on every git call; on the command line, so they win over any file's. */
const SETTINGS = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "protocol.allow=never",
  "protocol.https.allow=always",
  "protocol.file.allow=always",
  "protocol.ext.allow=never",
  "credential.helper=",
  "uploadpack.allowAnySHA1InWant=true",
  "uploadpack.allowFilter=true",
  "submodule.recurse=false",
  "fetch.recurseSubmodules=false",
  "gc.auto=0",
  "maintenance.auto=false",
];

/**
 * The `upload-pack` git starts in the worktree's repository when objects are fetched from it by
 * path. Git doesn't pass its command-line settings to that process (a local repository's
 * environment is cleared), so it is named with its own, which win over the repository's: no
 * hooks, no monitor, and any object may be asked for by its id. (`uploadpack.packObjectsHook`
 * is never taken from a repository's own settings, so the worktree can't set one.)
 */
export const UPLOAD_PACK =
  "git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c uploadpack.allowAnySHA1InWant=true -c uploadpack.allowFilter=true upload-pack";

/**
 * Name the worktree as the remote `src` of a repository the server made, so objects are fetched
 * from it by id, through `UPLOAD_PACK`. False when git refused.
 */
export async function addSource(run: GitRun, worktree: string): Promise<boolean> {
  if ((await run(["remote", "add", "src", "--", worktree])).code !== 0) return false;
  return (await run(["config", "remote.src.uploadpack", UPLOAD_PACK])).code === 0;
}

/** The variable the app's own credential helper reads the token from, for this process only. */
const TOKEN_ENV = "HARDEN_PREVIEW_GIT_TOKEN";

/**
 * The app's GitHub sign-in as a credential helper for github.com over https only. The token is
 * in this git process's environment, never on a command line.
 */
const GITHUB_HELPER = `credential.https://github.com.helper=!f() { echo username=x-access-token; echo "password=$${TOKEN_ENV}"; }; f`;

/** The environment of every call: nothing of the app's own but `PATH`. */
export function isolatedGitEnv(
  base: NodeJS.ProcessEnv,
  home: string,
  emptyConfig: string,
  token: string | null,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // `undefined` takes a variable out of what the exec helper passes on.
  for (const key of Object.keys(base)) env[key] = undefined;
  return {
    ...env,
    PATH: base.PATH ?? "",
    HOME: home,
    LANG: "C",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_SYSTEM: emptyConfig,
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    ...(token ? { [TOKEN_ENV]: token } : {}),
  };
}

/** A check folder older than this was left by a check that never finished (the app stopped). */
const STALE_MS = 60 * 60_000;

function removeStale(root: string): void {
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > STALE_MS) {
        rmSync(path, { recursive: true, force: true });
      }
    } catch {
      // Gone already, or another check's: left alone.
    }
  }
}

/** A git call in one repository the server made; its result. */
export type GitRun = (args: string[], timeoutMs?: number) => Promise<ExecResult>;

export interface IsolatedGit {
  /** The check's own bare repository. */
  readonly dir: string;
  /** Git in the check's repository. */
  readonly scratch: GitRun;
  /** Git in another repository the server made (the build folder), isolated the same way. */
  in(repo: string): GitRun;
  /** An `Exec` whose git calls are isolated the same way (the copy's project clones). */
  readonly exec: Exec;
  /** Remove the check's folder. */
  dispose(): void;
}

/**
 * A new check: a bare repository in a folder of its own under `<appHome>/CHECKS_DIR`, and the
 * isolated git that works in it. `token`: the app's GitHub sign-in, or null.
 */
export async function openIsolatedGit(input: {
  exec: Exec;
  appHome: string;
  token: string | null;
  env?: NodeJS.ProcessEnv;
}): Promise<IsolatedGit> {
  const root = join(input.appHome, CHECKS_DIR);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  removeStale(root);
  const folder = mkdtempSync(join(root, "check-"));
  chmodSync(folder, 0o700);
  const emptyConfig = join(folder, "empty.gitconfig");
  writeFileSync(emptyConfig, "", { mode: 0o600 });
  const dir = join(folder, "repo.git");
  const env = isolatedGitEnv(input.env ?? process.env, folder, emptyConfig, input.token);
  const settings = [...SETTINGS, ...(input.token ? [GITHUB_HELPER] : [])].flatMap((s) => ["-c", s]);
  const runIn =
    (repo: string): GitRun =>
    (args, timeoutMs = 60_000) =>
      input.exec("git", ["--no-replace-objects", ...settings, "-C", repo, ...args], {
        timeoutMs,
        env,
      });
  const init = await input.exec(
    "git",
    ["--no-replace-objects", ...settings, "init", "-q", "--bare", dir],
    {
      timeoutMs: 30_000,
      env,
    },
  );
  if (init.code !== 0) {
    rmSync(folder, { recursive: true, force: true });
    throw new Error(`git init: ${(init.stderr || init.stdout).trim().slice(0, 200)}`);
  }
  return {
    dir,
    scratch: runIn(dir),
    in: runIn,
    exec: (command, args, opts = {}) =>
      input.exec(
        command,
        command === "git" ? ["--no-replace-objects", ...settings, ...args] : args,
        {
          ...opts,
          env,
        },
      ),
    dispose: () => rmSync(folder, { recursive: true, force: true }),
  };
}
