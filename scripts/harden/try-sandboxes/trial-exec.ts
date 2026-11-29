/**
 * The trial server's tool runner: only git and Node's own tools run, every other program (`gh`,
 * `vercel`, `docker`, the agent CLIs) is reported missing, whatever is installed. `git remote
 * get-url <name>` is answered with the remote's configured URL (`git config --get
 * remote.<name>.url`): the private git configuration's `insteadOf` sends
 * `https://github.com/acme/widgets.git` to the local bare repository, and `get-url` would print
 * that path, so the project would read as a local one.
 */
import { basename } from "node:path";
import type { Exec, ExecResult } from "../../../apps/server/src/services/exec";
import { execLocate, type Locate } from "../../../apps/server/src/services/setup/tool-lookup";

const RUNS = new Set(["git", "node", "npm", "npx", "pnpm", "corepack"]);
const MISSING: ExecResult = {
  code: null,
  stdout: "",
  stderr: "",
  notFound: true,
  timedOut: false,
  path: null,
};

/** The program's bare name: `/opt/homebrew/bin/gh` and `gh.exe` are both `gh`. */
export function programName(command: string): string {
  return basename(command)
    .replace(/\.(?:exe|cmd|bat)$/i, "")
    .toLowerCase();
}

/** `… remote get-url <name>` as `… config --get remote.<name>.url`; other arguments unchanged. */
export function configuredRemoteUrl(args: string[]): string[] {
  const at = args.findIndex((arg, i) => arg === "remote" && args[i + 1] === "get-url");
  if (at < 0) return args;
  const rest = args.slice(at + 2);
  const name = rest[0] ?? "origin";
  if (rest.length > 1 || !/^[\w.-]+$/.test(name)) return args;
  return [...args.slice(0, at), "config", "--get", `remote.${name}.url`];
}

export function trialExec(base: Exec): Exec {
  return async (command, args, opts) => {
    const name = programName(command);
    if (!RUNS.has(name)) return MISSING;
    return base(command, name === "git" ? configuredRemoteUrl(args) : args, opts);
  };
}

/** The setup checks' look-up through the same runner: only those tools are found. */
export function trialLocate(exec: Exec): Locate {
  return execLocate(exec);
}
