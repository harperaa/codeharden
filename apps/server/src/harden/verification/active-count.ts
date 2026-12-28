import type { VerificationActiveCount } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { PageCtx } from "./page-actions";
import type { PrRun } from "./record-db";

/**
 * How many pull requests are in verification right now, for the sidebar's Verification badge
 * (`GET /api/harden/dashboard/verification/active-count`). A pull request counts once, when its
 * latest run is still `running` (started and not ended, which includes a run waiting on its
 * reviewer or a fix round). Preflights aren't pull requests: the record keeps them in tables of
 * their own, so `runs()` never returns them.
 */

type RunRow = Pick<PrRun, "projectId" | "prNumber" | "state"> & Partial<Pick<PrRun, "origin">>;

/**
 * The count over runs oldest first (as `VerificationRecordDb.runs` returns them): the last run
 * seen for a pull request is its latest. Only the projects in `projectIds` count, so a removed
 * project's run that never ended doesn't stay in the badge. The factory's own runs
 * (`origin: "factory"`) are left out, as the page's open list leaves them out: the factory's work
 * is shown in its own panel.
 */
export function activeCount(runs: readonly RunRow[], projectIds: ReadonlySet<string>): number {
  const latest = new Map<string, RunRow>();
  for (const run of runs) {
    if (run.origin === "factory" || !projectIds.has(run.projectId)) continue;
    latest.set(`${run.projectId}#${run.prNumber}`, run);
  }
  let n = 0;
  for (const run of latest.values()) if (run.state === "running") n++;
  return n;
}

/** The route's answer: 0 while the record can't be used or read, as the page shows no runs then. */
export function activeCountOf(ctx: PageCtx): VerificationActiveCount {
  if (ctx.db.status().state !== "ok") return { active: 0 };
  try {
    const ids = new Set(ctx.ports.projects().map((p) => p.id));
    return { active: activeCount(ctx.db.runs(), ids) };
  } catch (error) {
    ctx.ports.log(`verification: active count: ${errorMessage(error)}`);
    return { active: 0 };
  }
}
