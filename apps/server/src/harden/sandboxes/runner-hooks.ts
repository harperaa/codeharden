import type { RunnerCommand, RunnerCommandOf, RunnerRecord } from "@codeden/contracts";
import type { RunnerClient } from "../../runner/client";
import { ServiceError } from "../../services/errors";
import { brokeredCredential } from "./injection/github";

/**
 * The fork's two hooks on a runner other than the home runner (phases C6, C8), given to its
 * `RunnerClient` by the hub (one call site in `runner/hub.ts`, two in `runner/client.ts`):
 * - `handshake` is awaited after every handshake, before the runner is configured and before
 *   `onReady` resumes anything: a sandbox's runner gets its session's provider credentials and its
 *   install-script setting here (and, C8, its policy is written), so no session can start on a new
 *   link before they arrive. It never rejects.
 * - `command` sees each command before it is sent. A `git.push` goes through the push rule
 *   (§9.5), and a command carrying a brokered git credential (a clone, a fetch, the push) through
 *   the GitHub token's rule at the provider's proxy (C8): the hook sends it itself and returns its
 *   result. Every other command is sent as before, in the same tick.
 * The home runner gets neither: it is the person's own, and its pushes use their own git setup.
 */
export interface HardenRunnerHooks {
  handshake(client: RunnerClient): Promise<void>;
  /** The command's result when the fork carries it; undefined: send it as it is. */
  command(
    command: RunnerCommand,
    client: RunnerClient,
    timeoutMs?: number,
  ): Promise<unknown> | undefined;
}

/** What a server with the fork's sandboxes does in those hooks (`startHardenSandboxLifecycle`). */
export interface SandboxRunnerHandlers {
  handshake(record: RunnerRecord, client: RunnerClient): Promise<void>;
  push(
    record: RunnerRecord,
    command: RunnerCommandOf<"git.push">,
    client: RunnerClient,
  ): Promise<RunnerCommand>;
  /** Send a command that carries a brokered git credential (C8: the token at the proxy). */
  brokered?(
    record: RunnerRecord,
    command: RunnerCommand,
    send: (command: RunnerCommand) => Promise<unknown>,
  ): Promise<unknown>;
}

/** Each server's handlers, by its runner hub. */
const HANDLERS = new WeakMap<object, SandboxRunnerHandlers>();

/** Commands the hooks already carried, which pass through when the hook sends them itself. */
const CARRIED = new WeakSet<object>();

/** Set the handlers of the server whose hub is `hub`. */
export function registerSandboxRunnerHandlers(hub: object, handlers: SandboxRunnerHandlers): void {
  HANDLERS.set(hub, handlers);
}

/**
 * The hooks for a runner the hub adds, from the server's own record of it (never from what the
 * runner reports); none for the home runner. Without the fork's sandboxes (services made without
 * them) they do nothing, so upstream's behaviour is unchanged.
 */
export function hardenRunnerHooks(
  hub: object,
  record: RunnerRecord,
): HardenRunnerHooks | undefined {
  if (record.home) return undefined;
  return {
    handshake: (client) =>
      HANDLERS.get(hub)
        ?.handshake(record, client)
        .catch(() => undefined) ?? Promise.resolve(),
    command: (command, client, timeoutMs) => {
      // The handoff's push for this computer (hooks off, the person's own git setup) is the home
      // runner's only: any other runner pushes through the push rule (final review of the
      // fixes, minor 7).
      if (command.name === "harden.git.handoffPush") {
        return Promise.reject(
          new ServiceError(
            403,
            "sandbox_push_refused",
            "This runner pushes only through the push rule",
          ),
        );
      }
      if (CARRIED.has(command)) return undefined;
      const handlers = HANDLERS.get(hub);
      if (!handlers) return undefined;
      const send = (next: RunnerCommand) => {
        CARRIED.add(next);
        return client.request(next, timeoutMs);
      };
      const carry = (next: RunnerCommand) =>
        handlers.brokered && brokeredCredential(next)
          ? handlers.brokered(record, next, send)
          : send(next);
      if (command.name === "git.push") {
        return handlers.push(record, command, client).then(carry);
      }
      return brokeredCredential(command) ? carry(command) : undefined;
    },
  };
}
