import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import { CommandError } from "../errors";
import type { ProcessSupervisor } from "../process/supervisor";
import { endProcessesInside, processesStillInside } from "../process/worktree-processes";
import type { TerminalHost } from "../pty/terminal-host";
import { type DockerCli, hasComposeFile, removeComposeLeftovers } from "./compose";
import { assertRemovable, removeWorkspace } from "./removal";

/** How long a removal waits for Compose projects to be taken down (the server allows 2 minutes). */
const COMPOSE_WAIT_MS = 60_000;

export interface RemoveContext {
  home: string;
  supervisor: Pick<ProcessSupervisor, "killUnder">;
  terminals: Pick<TerminalHost, "closeUnder">;
  log?: (message: string) => void;
  /** Takes down Compose projects started in the worktree (#704); null: never (sandboxes, tests). */
  docker?: DockerCli | null;
}

/**
 * `workspace.remove` as the runner runs it. Refuses first, so a kept worktree's terminals and
 * processes keep running. Then closes its terminals and ends what agents left running in it (on
 * Windows, where that keeps the folder from being moved, also what an agent started before the
 * runner restarted: `removing`), takes down the Docker Compose projects started in it (#704:
 * only a worktree with a Compose file can have any), and deletes it.
 * When something still holds the folder, the error names what runs there.
 */
export async function removeWithLeftovers(
  cmd: RunnerCommandOf<"workspace.remove">,
  ctx: RemoveContext,
): Promise<RunnerCommandResult<"workspace.remove">> {
  const info = await assertRemovable(cmd, ctx.home);
  await ctx.terminals.closeUnder(cmd.path);
  await ctx.supervisor.killUnder(cmd.path);
  if (info.state !== "missing") {
    if (ctx.docker !== null && (await hasComposeFile(cmd.path))) {
      const { docker, log } = ctx;
      const home = resolve(ctx.home);
      const compose = removeComposeLeftovers({ home, removing: resolve(cmd.path), docker, log });
      // A slow Docker finishes in the background: the removal stays within the server's deadline.
      await Promise.race([compose, delay(COMPOSE_WAIT_MS, undefined, { ref: false })]);
    }
    const removing = { home: ctx.home, log: ctx.log, removing: true };
    await endProcessesInside(cmd.path, removing);
  }
  try {
    return await removeWorkspace(cmd, ctx.home, ctx.log);
  } catch (error) {
    if (!(error instanceof CommandError) || error.code !== "worktree_in_use") throw error;
    const holders = await processesStillInside(cmd.path);
    if (holders.length === 0) throw error;
    const named = holders.slice(0, 5).join(", ") + (holders.length > 5 ? ", ..." : "");
    throw new CommandError(error.code, `${error.message} Still running there: ${named}.`);
  }
}
