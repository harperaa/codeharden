import type { CloudBackendId, RunnerRecord, Session } from "@codeden/contracts";
import type { SandboxNoteEvent } from "./notes";
import type { HardenSandboxService } from "./wrapper";

/**
 * Why a sandbox with a runner record must not run now whatever its activity, or null
 * (`docs/codeharden-cloud-sandboxes.md` §10.1; the fixes' verification, N0 and N3):
 * - `kept_stop`: its session is archived, continues elsewhere (a finished handoff), or is gone.
 *   The archive rule keeps a clone holding work that isn't pushed, so the sandbox stays (Delete
 *   on the page follows that rule), but it is stopped: nobody works there any more, so neither
 *   the idle stop nor the spending cap would otherwise reach it before the hourly sweep. A
 *   handoff still in progress is not this: its sandbox is read and pushed from.
 * - `hold_stop`: a security hold is on its session. A hold refuses everything the agent asks
 *   the app for; stopping the sandbox ends what the agent left running there too, and a person
 *   reading the notice (a viewer) doesn't keep it awake.
 * The tick stops such a sandbox at once, even with a turn running, and never deletes it. A record
 * that names no session (a sign-in test's throwaway) or whose start still holds a slot is left to
 * its own owner and to the hourly sweep, which knows those.
 */
export function mustNotRun(
  sandboxes: Pick<HardenSandboxService, "holds" | "handoffs" | "capacity">,
  record: RunnerRecord,
  session: Session | undefined,
): SandboxNoteEvent | null {
  if (!record.sessionId) return null;
  if (sandboxes.capacity.holding(record.backend as CloudBackendId, record.sessionId)) return null;
  if (keptByArchiveRule(sandboxes, session)) return "kept_stop";
  if (record.sessionId && sandboxes.holds?.refusal(record.sessionId)) return "hold_stop";
  return null;
}

/**
 * The archive rule keeps the session's sandbox: its session is archived, continues elsewhere (a
 * finished handoff), or is gone. Unlike `mustNotRun` it has no exemption for a held slot: the
 * tick leaves a start in progress to its owner, but a wake must never start a kept sandbox,
 * whoever holds a slot under its session's id (the third verification, B8).
 */
export function keptByArchiveRule(
  sandboxes: Pick<HardenSandboxService, "handoffs">,
  session: Session | undefined,
): boolean {
  if (!session || session.archivedAt) return true;
  return sandboxes.handoffs?.holds(session.id)?.code === "handed_off";
}
