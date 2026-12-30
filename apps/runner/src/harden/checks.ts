import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  HARDEN_GIT_CONFIG_MAX,
  type HardenGitConfigEntry,
  hardenHeldEndpoint,
  hardenSignInSpec,
  type RunnerCommandOf,
  type RunnerCommandResult,
} from "@codeden/contracts";
import { hardenCheckOpenCodeEndpoint } from "@codeden/providers";
import { CommandError } from "../errors";
import { git } from "../git/exec";
import { childEnv } from "../process/env";

/**
 * The sandbox runner's read-only checks for the server (phase C6): a provider's version and its
 * sign-in status for the Sandboxes page's test, and a clone's git configuration and hooks for
 * the push rule. Neither changes anything; neither output ever holds a credential.
 */

/** `text` with every held credential value replaced, bounded to `max` characters. */
export function scrubbed(text: string, secrets: readonly string[], max: number): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join("***");
  return out.trim().slice(0, max);
}

interface Ran {
  code: number | null;
  output: string;
  missing: boolean;
}

/** Run an argument list (no shell) with `env` on top of the agents' environment; 30 s at most. */
function run(argv: readonly string[], env: Record<string, string>): Promise<Ran> {
  const [command, ...args] = argv;
  return new Promise((resolve) => {
    execFile(
      command as string,
      args,
      { env: childEnv(env), timeout: 30_000, windowsHide: true, maxBuffer: 256 * 1024 },
      (error, stdout, stderr) => {
        const missing = (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
        const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
        resolve({ code, output: `${stdout}\n${stderr}`, missing });
      },
    );
  });
}

/**
 * `harden.signIn.check`: the provider's `--version` and its own sign-in status, from this
 * runner's copy of the table (the server names the provider only, never a command), with the
 * credentials this runner holds for it. No model is called. The keyed Fake is scripted: signed
 * in exactly when its key is held. OpenCode at its own endpoint has no status command for it: its
 * check is that OpenCode resolves the endpoint's provider and model from the config it was sent.
 */
export async function checkSignIn(
  command: RunnerCommandOf<"harden.signIn.check">,
  held: Record<string, string> | undefined,
  /** Tests script the CLI's commands and OpenCode's answer about its endpoint. */
  deps: { run?: typeof run; checkEndpoint?: typeof hardenCheckOpenCodeEndpoint } = {},
): Promise<RunnerCommandResult<"harden.signIn.check">> {
  const exec = deps.run ?? run;
  const checkEndpoint = deps.checkEndpoint ?? hardenCheckOpenCodeEndpoint;
  const spec = hardenSignInSpec(command.provider);
  if (!spec) throw new CommandError("unknown_provider", `${command.provider} has no sign-in here`);
  const env = held ?? {};
  const secrets = Object.values(env);
  if (spec.check.scripted) {
    const all = spec.options.some((o) => o.env.every((name) => env[name]));
    return {
      version: "1.0.0",
      auth: all ? "signed_in" : "signed_out",
      detail: all ? "Signed in with the key it was sent" : "No key was sent",
    };
  }
  let version: string | null = null;
  if (spec.check.version) {
    const ran = await exec(spec.check.version, env);
    if (ran.missing) {
      return {
        version: null,
        auth: "unknown",
        detail: `${spec.check.version[0]} isn't installed in this sandbox`,
      };
    }
    version = scrubbed(ran.output.split("\n").find((l) => l.trim()) ?? "", secrets, 200) || null;
  }
  // OpenCode at its own endpoint: its sign-in is the config the server sent, so the check is
  // that OpenCode resolves the endpoint's provider and model from it (still no model call).
  const endpoint = hardenHeldEndpoint(held);
  if (endpoint) {
    const found = await checkEndpoint(env, endpoint);
    return {
      version,
      auth: found.resolved ? "signed_in" : "signed_out",
      detail: scrubbed(found.detail, secrets, 2000) || null,
    };
  }
  if (!spec.check.auth) {
    return { version, auth: "unknown", detail: "This CLI has no sign-in status command" };
  }
  const auth = await exec(spec.check.auth, env);
  return {
    version,
    auth: auth.missing ? "unknown" : auth.code === 0 ? "signed_in" : "signed_out",
    detail: scrubbed(auth.output, secrets, 2000) || null,
  };
}

/**
 * `git config --list --show-scope -z` output: `scope\0key\nvalue\0` per entry. `truncated` is
 * true when anything was left out or cut short (more than `HARDEN_GIT_CONFIG_MAX` entries, a
 * scope, key or value over its length, or a listing that doesn't end where an entry does): the
 * push rule refuses such a listing, since padding ahead of a key would otherwise hide it.
 */
export function parseGitConfig(raw: string): {
  config: HardenGitConfigEntry[];
  truncated: boolean;
} {
  const parts = raw.split("\0");
  // A complete listing ends with a NUL, so its last part is empty and the rest come in pairs.
  let truncated = parts.at(-1) !== "" || (parts.length - 1) % 2 !== 0;
  const out: HardenGitConfigEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (out.length >= HARDEN_GIT_CONFIG_MAX) {
      truncated = true;
      break;
    }
    const scope = parts[i] as string;
    const pair = parts[i + 1] as string;
    const nl = pair.indexOf("\n");
    const key = (nl < 0 ? pair : pair.slice(0, nl)).toLowerCase();
    const value = nl < 0 ? "" : pair.slice(nl + 1);
    if (scope.length > 32 || key.length > 512 || value.length > 4096) truncated = true;
    out.push({ scope: scope.slice(0, 32), key: key.slice(0, 512), value: value.slice(0, 4096) });
  }
  return { config: out, truncated };
}

/**
 * `harden.git.inspect`: the clone's effective git configuration (every scope, includes
 * resolved) and the hooks git would run, for the server's push rule (§9.5).
 */
export async function inspectGit(
  command: RunnerCommandOf<"harden.git.inspect">,
): Promise<RunnerCommandResult<"harden.git.inspect">> {
  const listed = await git(command.cwd, ["config", "--list", "--show-scope", "-z"], {
    okCodes: [0, 1],
  });
  const parsed = parseGitConfig(listed.stdout.toString("utf8"));
  // Exit 1 with output is a listing git gave up on part way (an unreadable include): incomplete.
  const config = parsed.config;
  let truncated = parsed.truncated || (listed.code !== 0 && listed.stdout.length > 0);
  const hooksPath = (await git(command.cwd, ["rev-parse", "--git-path", "hooks"])).stdout
    .toString("utf8")
    .trim();
  const dir = isAbsolute(hooksPath) ? hooksPath : join(command.cwd, hooksPath);
  let hooks: string[] = [];
  try {
    const found = readdirSync(dir)
      .filter((name) => !name.endsWith(".sample"))
      .filter((name) => {
        try {
          return statSync(join(dir, name)).isFile();
        } catch {
          return false;
        }
      });
    if (found.length > 64 || found.some((name) => name.length > 256)) truncated = true;
    hooks = found.slice(0, 64).map((name) => name.slice(0, 256));
  } catch {
    // No hooks folder: no hooks.
  }
  const pushBytes = command.branch ? await pushSize(command.cwd, command.branch) : null;
  const commit = command.branch ? await branchCommit(command.cwd, command.branch) : null;
  return { config, hooks, truncated, pushBytes, commit };
}

/** The commit `refs/heads/<branch>` points at, or null (F2: the push then names it). */
async function branchCommit(cwd: string, branch: string): Promise<string | null> {
  try {
    const out = await git(cwd, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}^{commit}`,
    ]);
    const id = out.stdout.toString("utf8").trim();
    return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * The on-disk size of what a push of `branch` would send: the objects reachable from it that no
 * `origin` remote-tracking ref reaches (final review, I-A). It only sizes the push's window; null
 * when git can't say (an older git, no such branch).
 */
async function pushSize(cwd: string, branch: string): Promise<number | null> {
  try {
    const out = await git(cwd, [
      "rev-list",
      "--objects",
      "--disk-usage",
      `refs/heads/${branch}`,
      "--not",
      "--remotes=origin",
    ]);
    const bytes = Number.parseInt(out.stdout.toString("utf8").trim(), 10);
    return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
  } catch {
    return null;
  }
}
