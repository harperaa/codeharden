import { randomUUID } from "node:crypto";
import { agentEventToNewEvent } from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { SessionRepo } from "../../services/sessions/repo";

/** `NoticeItem.code` of the timeline's sandbox notes: stops, wakes, rollovers, cost warnings. */
export const HARDEN_SANDBOX_NOTICE = "harden_sandbox";

/** What happened to a session's sandbox, as its note's `data.event` says it. */
export type SandboxNoteEvent =
  | "idle_stop"
  | "waiting_stop"
  | "spending_stop"
  | "woken"
  | "answer_woke"
  | "answer_carried"
  | "resume_held"
  | "rolled_over"
  | "run_cap_interrupted"
  | "run_cap_stopped"
  | "cap_not_extended"
  | "orphan_stop"
  /** Its session is archived, continues elsewhere or is gone; the sandbox is kept (N0). */
  | "kept_stop"
  /** A security hold was raised on its session (N3). */
  | "hold_stop"
  | "page_stop"
  | "hourly_warning"
  /** A credential rule at the provider's proxy couldn't be confirmed removed (C8). */
  | "policy_stop"
  /** A public link's port couldn't be confirmed closed at the provider (C9). */
  | "link_stop"
  /** Refs other than the session's own branch changed during its push window (final review). */
  | "ref_notice"
  /** The swap of a key at the provider's proxy was seen working on a real turn (final review). */
  | "proxy_confirmed";

/**
 * The session timeline's notes about its sandbox (`docs/codeharden-cloud-sandboxes.md` §10.2):
 * a notice item in the session's latest turn, through the event log like every other item.
 * Names and figures only, never a credential. A session with no turn yet gets none.
 */
export class SandboxNotes {
  constructor(
    private readonly deps: {
      store: EventStore;
      repo: SessionRepo;
      log?: (message: string) => void;
    },
  ) {}

  add(
    sessionId: string,
    note: { event: SandboxNoteEvent; message: string; level?: "info" | "warning" },
  ): void {
    const session = this.deps.repo.find(sessionId)?.session;
    const turnId = session ? this.deps.repo.rootTurnIds(session).at(-1) : undefined;
    if (!session?.rootThreadId || !turnId) return;
    try {
      this.deps.store.append([
        agentEventToNewEvent(sessionId, {
          type: "item.completed",
          threadId: session.rootThreadId,
          turnId,
          item: {
            id: `harden-sandbox-${randomUUID()}`,
            kind: "notice",
            status: "completed",
            level: note.level ?? "info",
            code: HARDEN_SANDBOX_NOTICE,
            message: note.message,
            data: { event: note.event },
          },
        }),
      ]);
    } catch (error) {
      this.deps.log?.(`sandboxes: note for ${sessionId}: ${String(error)}`);
    }
  }
}
