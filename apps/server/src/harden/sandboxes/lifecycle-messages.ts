import type { SandboxNoteEvent } from "./notes";

/**
 * What the lifecycle's timeline notes and a session's dev preview say about its sandbox
 * (`docs/codeharden-cloud-sandboxes.md` §10.1, §10.2). Plain words, names and figures only.
 */

/** What a session's dev preview says once its sandbox stopped or rolled over under it. */
export const PREVIEW_STOPPED =
  "The sandbox was stopped, and its dev server with it. Restart it to run it again (that wakes the sandbox).";
export const PREVIEW_ROLLED_OVER =
  "The sandbox's run was rolled over to a new one, which ended its dev server. Restart it to run it again.";

/** What a panel (a file, git, the diff, the browser) says of a session whose sandbox stopped. */
export const SANDBOX_STOPPED =
  "This session's sandbox is stopped (its disk is kept). Send a message, or open its files, to wake it.";

export const runCapInterrupted = () =>
  "The sandbox reached its run cap during a turn and its provider stopped it. It was resumed, and the turn continues where it was cut off.";

/** A turn its provider cut off that can't be resumed now (the spending cap, the ledger). */
export const runCapHeld = (why: string) =>
  `The sandbox reached its run cap during a turn and its provider stopped it. It wasn't resumed: ${why}. Its disk is kept; the turn continues where it was cut off once the next message wakes it.`;

/** At the spending cap a running turn's run isn't extended (F5): it ends at its expiry. */
export const capNotExtended = (why: string, expiresAt: number) =>
  `The sandbox's run isn't extended while spending is refused (${why}). The run ends at ${new Date(expiresAt).toISOString().slice(11, 16)} UTC, when its provider stops it even if the turn hasn't finished; the sandbox and its disk are then kept stopped, and the turn continues once the next message wakes it after the cap allows.`;

/** A sandbox reattach left stopped after a restart, and why. */
export const reattachHeld = (why: string) =>
  `After the restart the sandbox was left stopped: ${why}. Its disk is kept; the next message wakes it once that allows.`;

export const rolledOver = (minutes: number) =>
  `The sandbox's run neared its ${minutes >= 120 ? `${Math.round(minutes / 60)} h` : `${minutes}-minute`} cap and was rolled over to a new run between turns. Its disk is kept; terminals and dev servers were closed.`;

/** The answer to a request that ended with the sandbox's stop, which it woke. */
export const answerWoke = () =>
  "Your answer woke the sandbox. The question or approval it answered ended when the sandbox stopped, so the turn continues where it was and the agent asks again if it still needs to.";

export function stoppedMessage(
  event: SandboxNoteEvent,
  minutes: { idle: number; waiting: number },
  why?: string,
): string {
  switch (event) {
    case "idle_stop":
      return `The sandbox was stopped after ${minutes.idle} minutes without a turn, a terminal or a viewer. Its disk is kept; the next message wakes it.`;
    case "waiting_stop":
      return `The sandbox was stopped after ${minutes.waiting} minutes waiting on you (an unanswered question or approval, or a terminal nobody typed in). Its disk is kept and the session keeps its place: answering or sending a message wakes it, and the turn continues where it was.`;
    case "spending_stop":
      return `The sandbox was stopped: ${why ?? "its backend reached its spending cap"}. At the cap only a turn that is running keeps a sandbox going. Its disk is kept and the session keeps its place; it resumes when the cap allows (raise it in Settings › Sandboxes, or wait for next month).`;
    case "page_stop":
      return "The sandbox was stopped from Settings › Sandboxes. Its disk is kept; the next message wakes it.";
    case "run_cap_stopped":
      return "The sandbox's provider stopped it between turns (its run cap). Its disk is kept; the next message wakes it.";
    default:
      return "The sandbox was stopped. Its disk is kept; the next message wakes it.";
  }
}

export function wokenMessage(reason: string | undefined): string {
  const why =
    reason === "idle_stop"
      ? " after being stopped while idle"
      : reason === "waiting_stop"
        ? " after being stopped while it waited on you"
        : reason === "spending_stop"
          ? " after a spending-cap stop"
          : "";
  return `The sandbox was woken${why}; the session resumed where it was.`;
}
