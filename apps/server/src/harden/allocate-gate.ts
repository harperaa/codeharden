/**
 * The storage check before a new worktree (#224; the fork's call site is `beforeAllocate` in
 * `services/container.ts`, through `storage-admission.ts`).
 *
 * Upstream's check ran the whole worktree cleanup inside the start when the home was short of
 * space, and measured every worktree folder again, with no limit on how long that takes. A start
 * then waited on the removal of other sessions' worktrees, and an install whose workspaces had
 * grown past the default budget (20 GiB) refused every new worktree, retrying each minute while
 * the session showed only "starting".
 *
 * Here the steps are upstream's (check; when short, clean up and check again), with three
 * changes:
 * - A start waits for them at most `ALLOCATE_WAIT_MS`. Past that, the measuring or the cleanup
 *   carries on in the background and the start ends with `workspace_limit` and the reason; a new
 *   session is queued with it and retried by the queue (`launcher.ts`, `lifecycle.ts`).
 * - The budget is enforced only once a person set it (`budgetEnforced`). Until then a total at
 *   the budget is a warning (`onAdmitted(reason)`), and the start goes ahead. The free-space
 *   reserve always applies.
 * - Every refusal is reported (`onRefused`), and every start let through too (`onAdmitted`), so
 *   the inbox can say what is happening and clear itself (`storage-admission.ts`).
 * Starts that arrive together share one check and one cleanup. Background work catches its own
 * failures, which go to the log.
 */
import type { Settings } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../services/errors";
import { BUDGET_REACHED, type StorageMeter } from "../services/sessions/storage-meter";

/** How long a start waits for the storage check before it is queued instead. */
export const ALLOCATE_WAIT_MS = 20_000;

/** The end of every refusal's message: what the person can do. */
export const STORAGE_FIX = "Raise the budget or free space in Settings → Storage & runners.";

/** Whether a session's waiting reason is a refusal of this gate. */
export function isStorageWaiting(reason: string | undefined): boolean {
  return !!reason?.endsWith(STORAGE_FIX);
}

/**
 * `SessionService.startQueued`: whether a queued session's waiting reason stays on it while it
 * starts again (a storage refusal: the session keeps saying why until it is past it, and
 * `storage-admission.ts` clears it then).
 */
export function hardenKeepsWaiting(waiting: { reason: string } | undefined): boolean {
  return isStorageWaiting(waiting?.reason);
}

export interface AllocateGateDeps {
  meter: Pick<StorageMeter, "blocked" | "refresh">;
  /** The worktree cleanup's sweep (`WorktreeCleanup.sweep`). */
  sweep: () => Promise<unknown>;
  policy: () => Settings["worktrees"];
  /** Whether a total at the budget refuses starts (a person set the budget). Default: yes. */
  budgetEnforced?: () => boolean;
  /** A start was refused, with the message it ends with. */
  onRefused?: (message: string) => void;
  /** A start may go ahead; `warning` when the total is at a budget that isn't enforced. */
  onAdmitted?: (warning: string | null) => void;
  waitMs?: number;
  log?: (message: string) => void;
}

/** `beforeAllocate`: resolves when a new worktree may be made, else throws `workspace_limit`. */
export function hardenAllocateGate(deps: AllocateGateDeps): () => Promise<void> {
  const waitMs = deps.waitMs ?? ALLOCATE_WAIT_MS;
  const log = (what: string, error: unknown) =>
    deps.log?.(`workspace storage ${what}: ${errorMessage(error)}`);
  const waived = (reason: string) =>
    reason === BUDGET_REACHED && !(deps.budgetEnforced?.() ?? true);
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
  const admit = async (): Promise<{ refused: string | null; warning: string | null }> => {
    const reason = await check();
    if (!reason || waived(reason)) return { refused: null, warning: reason };
    await free();
    const again = await check();
    if (!again || waived(again)) return { refused: null, warning: again };
    return { refused: again, warning: null };
  };

  const refuse = (message: string): never => {
    deps.onRefused?.(message);
    throw new ServiceError(503, "workspace_limit", message);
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
      return refuse(
        freeing
          ? `Removing finished sessions' worktrees to make room is taking longer than usual; this session starts once there is room. ${STORAGE_FIX}`
          : `Measuring workspace storage is taking longer than usual; this session starts once it is done. ${STORAGE_FIX}`,
      );
    if (outcome.refused) return refuse(`${outcome.refused}. ${STORAGE_FIX}`);
    deps.onAdmitted?.(outcome.warning);
  };
}
