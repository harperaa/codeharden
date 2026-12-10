import {
  HARDEN_INSTALL_SCRIPTS_HINT,
  hardenEndpointModel,
  hardenHeldEndpoint,
  type RunnerCommandOf,
  type RunnerCommandResult,
  SETUP_TAIL_LIMIT,
  type SessionOptions,
} from "@codeden/contracts";
import type { RunnerCore } from "../commands";
import { CommandError } from "../errors";
import { checkSignIn, inspectGit } from "./checks";
import { hardenGitChanges, hardenGitWip, hardenHandoffPush } from "./handoff-git";
import { applyInstallScriptEnv, applyInstallScripts, INSTALL_SCRIPT_ENV } from "./install-scripts";
import { hardenPush } from "./push";
import { hardenFetchPr } from "./verify-fetch";

/**
 * What a runner in a sandbox keeps for its sessions (`docs/codeharden-cloud-sandboxes.md` §9.2,
 * §9.6, phase C6), in this process's memory only:
 * - the provider credentials the server sent over the link (`harden.credentials`), per provider,
 *   merged into that provider's session processes' environment and nobody else's. They are never
 *   put in `process.env` (a terminal, a setup command or a dev preview inherits that), never
 *   journaled, logged or written to disk, and gone when the process ends;
 * - whether package install scripts are off, so a setup failure says it may be why. A runner
 *   started as a sandbox's starts with them off (review fixes 2, F6): only the server's
 *   delivered `harden.installScripts { allow: true }` turns them on, so a delivery that fails
 *   or comes late leaves them off rather than on;
 * - the sandbox user's home, where the install-script settings are written. Only a runner
 *   started as a sandbox's has one (`main.ts`; tests give their own folder): a runner on this
 *   computer never touches the person's home.
 * While scripts are off, `INSTALL_SCRIPT_ENV` goes into every provider session's environment and,
 * in a sandbox's own runner process (`hardenProcessEnv`, from `main.ts`), into the process's
 * environment, which its setup commands, terminals, dev preview and providers all inherit.
 */
interface SandboxState {
  credentials: Map<string, Record<string, string>>;
  userHome: string | null;
  installScriptsOff: boolean;
  processEnv: boolean;
  /** The line each session's system prompt gets about a restricted network (§9.3, C7). */
  networkNotice: string | null;
}

/** Each runner's state, by its core and by its session host (which opens provider sessions). */
const STATES = new WeakMap<object, SandboxState>();

export interface HardenRunnerOptions {
  /**
   * The sandbox user's home, for the install-script settings; none on this computer. A runner
   * given one is a sandbox's, and starts with install scripts off.
   */
  hardenUserHome?: string;
  /**
   * This process is the sandbox's own runner (`main.ts`): the install-script variables go into
   * `process.env` too. Never for a runner inside another process (the tests' scripted sandboxes).
   */
  hardenProcessEnv?: boolean;
}

/**
 * Called once by `startRunner` (one call site): no credentials yet, and in a sandbox install
 * scripts off until the server says otherwise.
 */
export function registerHardenSandbox(core: Pick<RunnerCore, "host">, opts: HardenRunnerOptions) {
  const userHome = opts.hardenUserHome ?? null;
  const state: SandboxState = {
    credentials: new Map(),
    userHome,
    installScriptsOff: userHome !== null,
    processEnv: userHome !== null && opts.hardenProcessEnv === true,
    networkNotice: null,
  };
  if (userHome) applyInstallScripts(userHome, false);
  if (state.processEnv) applyInstallScriptEnv(process.env, false);
  STATES.set(core, state);
  STATES.set(core.host, state);
}

function stateOf(key: object): SandboxState | undefined {
  return STATES.get(key);
}

/**
 * A provider session's options with the credentials held for its provider added to its own
 * environment (for OpenCode at its own endpoint, with the session's model resolved to one of the
 * endpoint's), and the restricted-network notice added to its system prompt (one call site in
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
  const scripts = state?.installScriptsOff ? INSTALL_SCRIPT_ENV : undefined;
  const notice = state?.networkNotice;
  let out = opts;
  if (held || scripts) out = { ...out, env: { ...out.env, ...scripts, ...held } };
  // OpenCode signing in at its own endpoint: only the endpoint's models can answer here.
  const endpoint = hardenHeldEndpoint(held);
  if (endpoint) out = { ...out, model: hardenEndpointModel(out.model, endpoint) };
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
  | "harden.git.push"
  | "harden.network"
  | "harden.git.changes"
  | "harden.git.wip"
  | "harden.git.handoffPush"
  | "harden.git.fetchPr"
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
      if (state.processEnv) applyInstallScriptEnv(process.env, command.allow);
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
    case "harden.git.push":
      return hardenPush(command);
    case "harden.network":
      state.networkNotice = command.notice;
      return { restricted: command.notice !== null };
    // A handoff's listing and its `wip:` commit of exactly the confirmed paths (C10, final review).
    case "harden.git.changes":
      return hardenGitChanges(command);
    case "harden.git.wip":
      return hardenGitWip(command);
    case "harden.git.handoffPush":
      // The person's own computer only: a sandbox's runner pushes through the push rule (§9.5).
      if (state.userHome) {
        throw new CommandError(
          "not_allowed",
          "A sandbox's runner pushes only with harden.git.push",
        );
      }
      return hardenHandoffPush(command);
    // Verification's outside reviewer of a fork's pull request: a sandbox's runner only.
    case "harden.git.fetchPr":
      if (!state.userHome) {
        throw new CommandError(
          "not_allowed",
          "A fork's pull request head is fetched only in a sandbox's clone",
        );
      }
      return hardenFetchPr(command);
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
