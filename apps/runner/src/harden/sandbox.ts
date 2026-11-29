import {
  HARDEN_INSTALL_SCRIPTS_HINT,
  type RunnerCommandOf,
  type RunnerCommandResult,
  SETUP_TAIL_LIMIT,
  type SessionOptions,
} from "@codeden/contracts";
import type { RunnerCore } from "../commands";
import { checkSignIn, inspectGit } from "./checks";
import { applyInstallScripts } from "./install-scripts";

/**
 * What a runner in a sandbox keeps for its sessions (`docs/codeharden-cloud-sandboxes.md` §9.2,
 * §9.6, phase C6), in this process's memory only:
 * - the provider credentials the server sent over the link (`harden.credentials`), per provider,
 *   merged into that provider's session processes' environment and nobody else's. They are never
 *   put in `process.env` (a terminal, a setup command or a dev preview inherits that), never
 *   journaled, logged or written to disk, and gone when the process ends;
 * - whether package install scripts are off, so a setup failure says it may be why;
 * - the sandbox user's home, where the install-script settings are written. Only a runner
 *   started as a sandbox's has one (`main.ts`; tests give their own folder): a runner on this
 *   computer never touches the person's home.
 */
interface SandboxState {
  credentials: Map<string, Record<string, string>>;
  userHome: string | null;
  installScriptsOff: boolean;
  /** The line each session's system prompt gets about a restricted network (§9.3, C7). */
  networkNotice: string | null;
}

/** Each runner's state, by its core and by its session host (which opens provider sessions). */
const STATES = new WeakMap<object, SandboxState>();

export interface HardenRunnerOptions {
  /** The sandbox user's home, for the install-script settings; none on this computer. */
  hardenUserHome?: string;
}

/** Called once by `startRunner` (one call site): the runner's state starts empty. */
export function registerHardenSandbox(core: Pick<RunnerCore, "host">, opts: HardenRunnerOptions) {
  const state: SandboxState = {
    credentials: new Map(),
    userHome: opts.hardenUserHome ?? null,
    installScriptsOff: false,
    networkNotice: null,
  };
  STATES.set(core, state);
  STATES.set(core.host, state);
}

function stateOf(key: object): SandboxState | undefined {
  return STATES.get(key);
}

/**
 * A provider session's options with the credentials held for its provider added to its own
 * environment, and the restricted-network notice added to its system prompt (one call site in
 * `session-host.ts`). The object passed in isn't changed, and nothing else sees the result: each
 * adapter passes `env` to its own process only.
 */
export function hardenSessionOptions(
  host: object,
  providerId: string,
  opts: SessionOptions,
): SessionOptions {
  const state = stateOf(host);
  const held = state?.credentials.get(providerId);
  const notice = state?.networkNotice;
  let out = opts;
  if (held) out = { ...out, env: { ...out.env, ...held } };
  if (notice && !out.systemPrompt?.includes(notice)) {
    out = { ...out, systemPrompt: out.systemPrompt ? `${out.systemPrompt}\n\n${notice}` : notice };
  }
  return out;
}

/** Every value held now (for scrubbing output). */
function heldValues(state: SandboxState): string[] {
  return [...state.credentials.values()].flatMap((env) => Object.values(env));
}

type HardenSandboxCommand = RunnerCommandOf<
  | "harden.credentials"
  | "harden.installScripts"
  | "harden.signIn.check"
  | "harden.git.inspect"
  | "harden.network"
>;

/** The fork's sandbox commands (one `case` group in `commands.ts`). */
export async function executeHardenSandbox(
  core: RunnerCore,
  command: HardenSandboxCommand,
): Promise<RunnerCommandResult<HardenSandboxCommand["name"]>> {
  const state = stateOf(core);
  if (!state) throw new Error("The runner's sandbox state isn't registered");
  switch (command.name) {
    case "harden.credentials": {
      // Replaced as a whole: a credential the person removed since isn't kept.
      state.credentials = new Map(Object.entries(command.providers).map(([p, env]) => [p, env]));
      return { providers: [...state.credentials.keys()] };
    }
    case "harden.installScripts": {
      state.installScriptsOff = !command.allow;
      if (!state.userHome) return { changed: [], skipped: true };
      return { changed: applyInstallScripts(state.userHome, command.allow), skipped: false };
    }
    case "harden.signIn.check": {
      const result = await checkSignIn(command, state.credentials.get(command.provider));
      const detail = result.detail;
      if (!detail) return result;
      // Belt and braces: nothing any provider printed carries a value this runner holds.
      let clean = detail;
      for (const secret of heldValues(state)) clean = clean.split(secret).join("***");
      return { ...result, detail: clean };
    }
    case "harden.git.inspect":
      return inspectGit(command);
    case "harden.network":
      state.networkNotice = command.notice;
      return { restricted: command.notice !== null };
  }
}

type Prepared = RunnerCommandResult<"workspace.prepare">;

/**
 * A prepared workspace's setup result, with the hint that install scripts were off added to a
 * failed command's output tail (§9.6; one call site in `commands.ts`).
 */
export async function hardenSetupHint(
  core: Pick<RunnerCore, "host">,
  prepared: Promise<Prepared>,
): Promise<Prepared> {
  const result = await prepared;
  if (!stateOf(core)?.installScriptsOff || !result.setup?.some((s) => !s.ok)) return result;
  const room = SETUP_TAIL_LIMIT - HARDEN_INSTALL_SCRIPTS_HINT.length - 2;
  return {
    ...result,
    setup: result.setup.map((step) =>
      step.ok
        ? step
        : {
            ...step,
            outputTail: `${(step.outputTail ?? "").slice(-room)}\n\n${HARDEN_INSTALL_SCRIPTS_HINT}`
              .trim()
              .slice(-SETUP_TAIL_LIMIT),
          },
    ),
  };
}
