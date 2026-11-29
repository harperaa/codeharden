import type { RunnerCommand, RunnerCommandOf, RunnerRecord } from "@codeden/contracts";
import type { RunnerClient } from "../../runner/client";

/**
 * The fork's two hooks on a runner other than the home runner (phase C6), given to its
 * `RunnerClient` by the hub (one call site in `runner/hub.ts`, two in `runner/client.ts`):
 * - `handshake` is awaited after every handshake, before the runner is configured and before
 *   `onReady` resumes anything: a sandbox's runner gets its session's provider credentials and its
 *   install-script setting here, so no session can start on a new link before they arrive. It
 *   never rejects.
 * - `command` sees each command before it is sent. Only `git.push` is held, for the push rule
 *   (§9.5); every other command is sent as before, in the same tick.
 * The home runner gets neither: it is the person's own, and its pushes use their own git setup.
 */
export interface HardenRunnerHooks {
  handshake(client: RunnerClient): Promise<void>;
  command(command: RunnerCommand, client: RunnerClient): Promise<RunnerCommand> | undefined;
}

/** What a server with the fork's sandboxes does in those hooks (`startHardenSandboxLifecycle`). */
export interface SandboxRunnerHandlers {
  handshake(record: RunnerRecord, client: RunnerClient): Promise<void>;
  push(
    record: RunnerRecord,
    command: RunnerCommandOf<"git.push">,
    client: RunnerClient,
  ): Promise<RunnerCommand>;
}

/** Each server's handlers, by its runner hub. */
const HANDLERS = new WeakMap<object, SandboxRunnerHandlers>();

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
    command: (command, client) => {
      if (command.name !== "git.push") return undefined;
      return HANDLERS.get(hub)?.push(record, command, client);
    },
  };
}
