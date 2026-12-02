import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import type { Exec, ExecResult } from "../../services/exec";
import type { GroupExec } from "./group-exec";

/**
 * Git for what Prod preview decides (`docs/codeharden-prod-preview.md`, "Where the base comes
 * from"): the head commit, the base, what changed, the commit's files and the build folder's
 * checkout. None of it runs in, or reads settings from, the session's worktree or the project's
 * repository, which an agent can change (an `insteadOf` that sends the app's own `ls-remote`
 * elsewhere, a replace ref that makes `diff` see another tree, a `core.sshCommand` or a
 * credential helper that would run as the app).
 *
 * Every call runs in a repository the server made itself, in a folder of its own inside the
 * app's home (mode 0700), with an environment of its own: nothing inherited, a fixed `PATH`
 * (git's own folder and the system's), no system or global git configuration, no replace
 * objects, no hooks, no file-system monitor, only the https and local-path transports, no
 * prompt, every received object checked (fsck), and no credential helper; the app's own GitHub
 * sign-in is given only to the calls that talk to github.com, for github.com over https. The
 * worktree is only ever a place objects are fetched from by their id: the `upload-pack` git
 * starts there does read that repository's settings (the ones `UPLOAD_PACK` names win), but
 * git checks every object it receives against its id, so what comes back is what the id names.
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
  // Every object received is checked, not only against its id.
  "transfer.fsckObjects=true",
  "fetch.fsckObjects=true",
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

/** The environment of every call: nothing of the app's own; `base.PATH` is the fixed one. */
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
    // A missing object is an error, never a fetch git starts by itself: a source that lacks one
    // (a shallow repository) would otherwise start fetch after fetch.
    GIT_NO_LAZY_FETCH: "1",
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
export type GitRun = (args: string[], timeoutMs?: number, input?: string) => Promise<ExecResult>;

/**
 * The most output a check's git call may give, per stream. Output that reaches it was cut off,
 * and a call whose output was cut off failed: what it would have said can't be told.
 */
export const OUTPUT_CAP = 64 * 1024 * 1024;

/** How long one of a check's git calls may take before it failed (a fetch included). */
export const CHECK_TIMEOUT_MS = 60_000;

export interface IsolatedGit {
  /** The check's own bare repository. */
  readonly dir: string;
  /** Git in the check's repository, without the app's GitHub sign-in. */
  readonly scratch: GitRun;
  /**
   * Git in the check's repository with the app's GitHub sign-in, for github.com over https only:
   * for the calls that read the recorded repository, and no others.
   */
  readonly github: GitRun;
  /** Git in another repository the server made (the build folder), isolated the same way. */
  in(repo: string): GitRun;
  /** An `Exec` whose git calls are isolated the same way (the copy's project clones). */
  readonly exec: Exec;
  /** Remove the check's folder. */
  dispose(): void;
}

/**
 * The folder for the checks, made by the app: refused when something else (a link to elsewhere)
 * is in its place, so a check never writes where a link points.
 */
function checksRoot(appHome: string): string {
  const root = join(appHome, CHECKS_DIR);
  try {
    const found = lstatSync(root);
    if (found.isSymbolicLink() || !found.isDirectory()) {
      throw new Error(`${root} isn't a folder the app made; it is left alone`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    mkdirSync(root, { mode: 0o700 });
  }
  chmodSync(root, 0o700);
  return root;
}

/**
 * The `PATH` of a check's git: git's own folder and the system's, nothing else of the app's. Git
 * finds its own programs (`git-remote-https`, `upload-pack`) in its own folders; the shell it
 * starts for `UPLOAD_PACK` and the app's credential helper needs `sh` and `echo`. Null when git
 * can't be found where the app looks for it.
 */
async function checkPath(
  exec: GroupExec,
  base: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  const found = await exec("git", ["--version"], {
    timeoutMs: 15_000,
    env: { PATH: base.PATH },
    signal,
  });
  if (found.code !== 0 || !found.path || !isAbsolute(found.path)) return null;
  return [dirname(found.path), "/usr/bin", "/bin"].join(delimiter);
}

/**
 * A new check: a bare repository in a folder of its own under `<appHome>/CHECKS_DIR`, and the
 * isolated git that works in it. `exec`: the app's is `groupExec`, so a call that times out or is
 * cancelled ends with everything it started. `token`: the app's GitHub sign-in, or null.
 * `signal`: cancels every call (a stop while the build folder is filled). `outputCap`: for tests
 * only, a smaller `OUTPUT_CAP`.
 */
export async function openIsolatedGit(input: IsolatedGitInput): Promise<IsolatedGit> {
  const root = checksRoot(input.appHome);
  removeStale(root);
  const folder = mkdtempSync(join(root, "check-"));
  try {
    return await openIn(folder, input);
  } catch (error) {
    // The check's folder goes on every path that doesn't hand it on.
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

interface IsolatedGitInput {
  exec: GroupExec;
  appHome: string;
  token: string | null;
  env?: NodeJS.ProcessEnv;
  outputCap?: number;
  signal?: AbortSignal;
}

async function openIn(folder: string, input: IsolatedGitInput): Promise<IsolatedGit> {
  chmodSync(folder, 0o700);
  const emptyConfig = join(folder, "empty.gitconfig");
  writeFileSync(emptyConfig, "", { mode: 0o600 });
  const dir = join(folder, "repo.git");
  const base = input.env ?? process.env;
  const signal = input.signal;
  const path = await checkPath(input.exec, base, signal);
  if (!path) throw new Error("git couldn't be found");
  const env = isolatedGitEnv({ ...base, PATH: path }, folder, emptyConfig, null);
  const withToken = input.token
    ? isolatedGitEnv({ ...base, PATH: path }, folder, emptyConfig, input.token)
    : env;
  const cap = input.outputCap ?? OUTPUT_CAP;
  const plain = SETTINGS.flatMap((s) => ["-c", s]);
  const signed = input.token ? [...plain, "-c", GITHUB_HELPER] : plain;
  const call =
    (settings: string[], callEnv: NodeJS.ProcessEnv) =>
    async (args: string[], timeoutMs = CHECK_TIMEOUT_MS, stdin?: string): Promise<ExecResult> => {
      const res = await input.exec("git", ["--no-replace-objects", ...settings, ...args], {
        timeoutMs,
        env: callEnv,
        maxOutput: cap,
        signal,
        ...(stdin === undefined ? {} : { input: stdin }),
      });
      if (signal?.aborted) return { ...res, code: null, stdout: "", stderr: "cancelled" };
      // Cut off: what it would have said can't be told.
      if (res.stdout.length >= cap || res.stderr.length >= cap) {
        return { ...res, code: null, stdout: "", stderr: "the output was too long to read" };
      }
      return res;
    };
  const runIn =
    (repo: string): GitRun =>
    (args, timeoutMs, stdin) =>
      call(plain, env)(["-C", repo, ...args], timeoutMs, stdin);
  const init = await call(plain, env)(["init", "-q", "--bare", dir], 30_000);
  if (init.code !== 0) {
    throw new Error(`git init: ${(init.stderr || init.stdout).trim().slice(0, 200)}`);
  }
  return {
    dir,
    scratch: runIn(dir),
    github: (args, timeoutMs, stdin) =>
      call(signed, withToken)(["-C", dir, ...args], timeoutMs, stdin),
    in: runIn,
    exec: (command, args, opts = {}) =>
      command === "git"
        ? call(plain, env)(args, opts.timeoutMs)
        : input.exec(command, args, { ...opts, env, signal }),
    dispose: () => rmSync(folder, { recursive: true, force: true }),
  };
}
