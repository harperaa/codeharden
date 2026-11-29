import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  type HardenGitConfigEntry,
  hardenSignInSpec,
  type RunnerCommandOf,
  type RunnerCommandResult,
} from "@codeden/contracts";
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
 * in exactly when its key is held.
 */
export async function checkSignIn(
  command: RunnerCommandOf<"harden.signIn.check">,
  held: Record<string, string> | undefined,
): Promise<RunnerCommandResult<"harden.signIn.check">> {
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
    const ran = await run(spec.check.version, env);
    if (ran.missing) {
      return {
        version: null,
        auth: "unknown",
        detail: `${spec.check.version[0]} isn't installed in this sandbox`,
      };
    }
    version = scrubbed(ran.output.split("\n").find((l) => l.trim()) ?? "", secrets, 200) || null;
  }
  if (!spec.check.auth) {
    return { version, auth: "unknown", detail: "This CLI has no sign-in status command" };
  }
  const auth = await run(spec.check.auth, env);
  return {
    version,
    auth: auth.missing ? "unknown" : auth.code === 0 ? "signed_in" : "signed_out",
    detail: scrubbed(auth.output, secrets, 2000) || null,
  };
}

const MAX_ENTRIES = 4000;

/** `git config --list --show-scope -z` output: `scope\0key\nvalue\0` per entry. */
export function parseGitConfig(raw: string): HardenGitConfigEntry[] {
  const parts = raw.split("\0");
  const out: HardenGitConfigEntry[] = [];
  for (let i = 0; i + 1 < parts.length && out.length < MAX_ENTRIES; i += 2) {
    const scope = parts[i] as string;
    const pair = parts[i + 1] as string;
    const nl = pair.indexOf("\n");
    const key = (nl < 0 ? pair : pair.slice(0, nl)).toLowerCase();
    const value = nl < 0 ? "" : pair.slice(nl + 1);
    out.push({ scope: scope.slice(0, 32), key: key.slice(0, 512), value: value.slice(0, 4096) });
  }
  return out;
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
  const config = parseGitConfig(listed.stdout.toString("utf8"));
  const hooksPath = (await git(command.cwd, ["rev-parse", "--git-path", "hooks"])).stdout
    .toString("utf8")
    .trim();
  const dir = isAbsolute(hooksPath) ? hooksPath : join(command.cwd, hooksPath);
  let hooks: string[] = [];
  try {
    hooks = readdirSync(dir)
      .filter((name) => !name.endsWith(".sample"))
      .filter((name) => {
        try {
          return statSync(join(dir, name)).isFile();
        } catch {
          return false;
        }
      })
      .slice(0, 64)
      .map((name) => name.slice(0, 256));
  } catch {
    // No hooks folder: no hooks.
  }
  return { config, hooks };
}
