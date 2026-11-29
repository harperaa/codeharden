import type { CloudBackendSettings, Session } from "@codeden/contracts";

/**
 * What keeps a cloud sandbox running (`docs/codeharden-cloud-sandboxes.md` §10.1), decided from
 * the server's own state only. A sandbox runner is untrusted: what it reports about itself can
 * never extend spending past the spending cap, and below it only counts as `held`, which is
 * bounded by the backend's waiting stop.
 */

/** Statuses in which the session's turn is actually running: the only activity at the cap. */
export const TURN_RUNNING = new Set<Session["status"]>(["starting", "running"]);

/** A turn is open (running or waiting on a person): it is never rolled over under it. */
export const TURN_OPEN = new Set<Session["status"]>(["starting", "running", "waiting"]);

/**
 * - `turn`: the server's own status says a turn runs, or a message is being delivered;
 * - `work`: a person is looking (a browser viewer);
 * - `preview`: its dev preview is in use: its public link's gate passed a request on within
 *   about a minute while the server holds that link (the final review's I-D). A preview that
 *   merely runs is not activity: nobody using it for the idle stop's minutes lets the sandbox stop;
 * - `held`: only waiting on a person: an unanswered question or approval, or a terminal the
 *   runner reports open (its claim, untrusted);
 * - null: nothing.
 * `turn`, `work` and `preview` keep the idle clock at zero; `held` doesn't.
 */
export type SandboxActivity = "turn" | "work" | "preview" | "held" | null;

export interface ActivityInput {
  status: Session["status"];
  delivering: boolean;
  viewers: number;
  /** Its dev preview is in use (`SandboxPreviews.inUse`), not merely running. */
  previewRunning: boolean;
  /** The sandbox's runner says a terminal is open there: untrusted. */
  runnerTerminals: boolean;
}

export function activityOf(input: ActivityInput): SandboxActivity {
  if (TURN_RUNNING.has(input.status) || input.delivering) return "turn";
  if (input.viewers > 0) return "work";
  if (input.previewRunning) return "preview";
  if (input.status === "waiting" || input.runnerTerminals) return "held";
  return null;
}

/** Whether the activity resets the idle clock. */
export function keepsAwake(activity: SandboxActivity): boolean {
  return activity === "turn" || activity === "work" || activity === "preview";
}

export type StopEvent = "spending_stop" | "idle_stop" | "waiting_stop";

/**
 * Whether a running sandbox stops now, and why:
 * - at the spending cap (or while spending can't be counted), everything but a running turn
 *   stops: a preview, a viewer, a terminal and a session waiting on a person alike;
 * - below it, `held` lasts at most the waiting stop (never less than the idle stop) after the
 *   last activity, and nothing at all lasts the idle stop.
 */
export function stopDecision(input: {
  activity: SandboxActivity;
  atCap: boolean;
  idleMs: number;
  settings: Pick<CloudBackendSettings, "idleStopMinutes" | "waitingStopMinutes">;
}): StopEvent | null {
  const { activity, settings } = input;
  if (input.atCap) return activity === "turn" ? null : "spending_stop";
  if (keepsAwake(activity)) return null;
  const idle = settings.idleStopMinutes * 60_000;
  if (activity === "held") {
    const waiting = Math.max(idle, settings.waitingStopMinutes * 60_000);
    return input.idleMs >= waiting ? "waiting_stop" : null;
  }
  return input.idleMs >= idle ? "idle_stop" : null;
}
