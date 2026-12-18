/**
 * The storage check before a new worktree (#224; the fork's call site is `beforeAllocate` in
 * `services/container.ts`).
 *
 * Upstream's check ran the whole worktree cleanup inside the start when the home was short of
 * space: every due worktree removed one after another, then every worktree folder measured
 * again, with no limit on how long that takes. A new session's start waited on the removal of
 * other sessions' worktrees, so one removal that hung (a git lock, a process that would not
 * end) left every new session in `starting` with no worktree, no message and no error.
 *
 * Here the steps are upstream's (check; when short of space, clean up and check again), but a
 * start waits for them at most `ALLOCATE_WAIT_MS`. A cleanup that frees the space in time lets
 * the start go ahead, as before. Past the wait, the measuring or the cleanup carries on in the
 * background and the start ends with `workspace_limit` and the reason: a new session is then
 * queued with it and retried by the queue (`launcher.ts`, `lifecycle.ts`) once there is room,
 * instead of sitting in `starting`. Starts that arrive together share one check and one
 * cleanup. Background work catches its own failures, which go to the log.
 */
import type { Settings } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../services/errors";
import type { StorageMeter } from "../services/sessions/storage-meter";

/** How long a start waits for the storage check before it is queued instead. */
export const ALLOCATE_WAIT_MS = 20_000;

export interface AllocateGateDeps {
  meter: Pick<StorageMeter, "blocked" | "refresh">;
  /** The worktree cleanup's sweep (`WorktreeCleanup.sweep`). */
  sweep: () => Promise<unknown>;
  policy: () => Settings["worktrees"];
  waitMs?: number;
  log?: (message: string) => void;
}

const FREE_SPACE = "Open Settings → Storage & runners to free space.";

function limit(message: string): ServiceError {
  return new ServiceError(503, "workspace_limit", message);
}

/** `beforeAllocate`: resolves when a new worktree may be made, else throws `workspace_limit`. */
export function hardenAllocateGate(deps: AllocateGateDeps): () => Promise<void> {
  const waitMs = deps.waitMs ?? ALLOCATE_WAIT_MS;
  const log = (what: string, error: unknown) =>
    deps.log?.(`workspace storage ${what}: ${errorMessage(error)}`);
  let checking: Promise<string | null> | null = null;
  let freeing: Promise<void> | null = null;

  const check = (): Promise<string | null> => {
    if (checking) return checking;
    const run = deps.meter.blocked(deps.policy()).finally(() => {
      if (checking === run) checking = null;
    });
    checking = run;
    // A start that stopped waiting leaves this running: its failure is logged, never unhandled.
    run.catch((error: unknown) => log("check failed", error));
    return run;
  };

  /** The cleanup, then fresh numbers; never rejects (a failure is logged). */
  const free = (): Promise<void> => {
    if (freeing) return freeing;
    const run = (async () => {
      await deps.sweep();
      await deps.meter.refresh();
    })()
      .catch((error: unknown) => log("cleanup failed", error))
      .finally(() => {
        if (freeing === run) freeing = null;
      });
    freeing = run;
    return run;
  };

  /** Upstream's steps: check, and when short of space clean up and check again. */
  const admit = async (): Promise<string | null> => {
    if (!(await check())) return null;
    await free();
    return check();
  };

  return async () => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), waitMs);
      timer.unref?.();
    });
    const attempt = admit();
    // Past the wait nobody awaits it; `check` and `free` already log their failures.
    attempt.catch(() => undefined);
    let outcome: Awaited<typeof attempt> | "late";
    try {
      outcome = await Promise.race([attempt, late]);
    } finally {
      clearTimeout(timer);
    }
    if (outcome === "late")
      throw limit(
        freeing
          ? `Removing finished sessions' worktrees to make room is taking longer than usual; this session starts once there is room. ${FREE_SPACE}`
          : "Checking workspace storage is taking longer than usual; this session starts once it is done.",
      );
    if (outcome) throw limit(`${outcome}. ${FREE_SPACE}`);
  };
}
