import type { RateLimitReading } from "../../services/factory/availability";
import type { ActiveRun } from "./active-run";
import type { VerificationPorts } from "./ports";

/**
 * A run that has no reviewer yet because no provider can take one. The wait is said (the log,
 * `get_verification`), and it ends: after `REVIEWER_RETRY_MINUTES` a provider that is only
 * skipped for a while after a failure is tried as well, and after `REVIEWER_WAIT_MINUTES` the run
 * ends `not_verified`, with the reason no reviewer could start. Before this, the reason was kept in
 * memory only and a run could wait until its pull request merged.
 */

/** From here on, a provider skipped after an earlier failure is tried too. */
export const REVIEWER_RETRY_MINUTES = 10;
/** The longest a run waits for a reviewer. */
export const REVIEWER_WAIT_MINUTES = 30;

/** Whether this pick is a retry: the run has waited long enough to try skipped providers too. */
export function reviewerRetryDue(a: ActiveRun, nowMs: number): boolean {
  return waitedMinutes(a, nowMs) >= REVIEWER_RETRY_MINUTES;
}

function waitedMinutes(a: ActiveRun, nowMs: number): number {
  return a.reviewerWaitSinceMs === null ? 0 : (nowMs - a.reviewerWaitSinceMs) / 60_000;
}

/** No provider can review now: note why, and give up once the time is up. */
export function reviewerWaits(
  ports: Pick<VerificationPorts, "log">,
  a: ActiveRun,
  why: string,
  nowMs: number,
): void {
  a.reviewerWaitSinceMs ??= nowMs;
  if (a.reviewerWait !== why) {
    ports.log(`verification: #${a.run.prNumber}: no reviewer yet: ${why}`);
    a.reviewerWait = why;
  }
  if (waitedMinutes(a, nowMs) < REVIEWER_WAIT_MINUTES) return;
  // Started again by itself once per head (`restart-review.ts`), so not a second time; an alert
  // run never is, and its head failed on something a person looks at.
  const next =
    a.run.trigger === "alert"
      ? "a person reviews it, or asks for verification again once a provider can work"
      : a.run.trigger === "retry"
        ? "it wasn't reviewed; ask for verification again once a provider can work"
        : "it wasn't reviewed; verification starts again by itself once a provider can work, once for this commit";
  a.reviewPerson = {
    cause: "provider_unavailable",
    detail: `No reviewer could start within ${REVIEWER_WAIT_MINUTES} minutes (${why.replace(/^Waiting: /, "")}): ${next}`,
  };
}

/** A reviewer was picked: the wait is over. */
export function reviewerFound(a: ActiveRun): void {
  a.reviewerWait = null;
  a.reviewerWaitSinceMs = null;
}

/** `weekly-opus`: a window of one model only (the provider's other models keep working). */
const MODEL_WINDOW = /^weekly-(.+)$/;

/**
 * Whether every limit `provider` is at now is one model's own weekly window, and not one of
 * `model`: a review on `model` can run although the provider reads as limited. False when no
 * window is limited, or when the model isn't known (it may be the limited one).
 */
export function limitedOnOtherModels(
  windows: ReadonlyArray<RateLimitReading & { windowId: string }>,
  provider: string,
  model: string | null,
  nowMs: number,
): boolean {
  if (!model) return false;
  const limited = windows.filter(
    (w) =>
      w.provider === provider &&
      w.status === "limited" &&
      (!w.resetsAt || Date.parse(w.resetsAt) > nowMs),
  );
  return (
    limited.length > 0 &&
    limited.every((w) => {
      const own = MODEL_WINDOW.exec(w.windowId)?.[1];
      return own !== undefined && !model.toLowerCase().includes(own);
    })
  );
}
