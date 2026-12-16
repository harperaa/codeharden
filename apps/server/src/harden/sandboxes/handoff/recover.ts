import { HARDEN_HANDOFF_TEXT, type HardenHandoffRecord, type Session } from "@codeden/contracts";
import type { AppServices } from "../../../services/container";
import { errorMessage } from "../../../services/errors";
import type { HandoffBook } from "./book";

/** How a new session's start ended, or `pending` while it still runs. */
export type Settled = "started" | "failed" | "pending";

export interface RecoverDeps {
  book: HandoffBook;
  services: AppServices;
  /** The old sessions held while their handoff finishes (they take no messages meanwhile). */
  inFlight: Set<string>;
  settle(sessionId: string, ms: number): Promise<Settled>;
  finish(source: Session, record: HardenHandoffRecord): Promise<void>;
  /** Settle a handoff whose wait ended (`HardenHandoffs.conclude`); true once settled. */
  conclude(source: Session, record: HardenHandoffRecord, outcome: Settled): Promise<boolean>;
  log?: (message: string) => void;
}

/** How long a restarted server waits for a handoff's new session to start before rolling back. */
export const RECOVER_WAIT_MS = 30 * 60_000;

export interface ConcludeDeps {
  book: Pick<HandoffBook, "drop">;
  /** Upstream's stop of a session (`SessionService.stop`). */
  stop(sessionId: string): Promise<unknown>;
  settle(sessionId: string, ms: number): Promise<Settled>;
  finish(source: Session, record: HardenHandoffRecord): Promise<void>;
  log?: (message: string) => void;
}

/**
 * A handoff whose wait for its new session ended (final review of the fixes, minor 11):
 * started, it completes; failed, it is rolled back; still starting after the wait, the new
 * session is stopped first and the handoff rolled back, so an old session is never usable beside
 * a new one that may still start (one that started meanwhile completes instead). True once
 * settled; false when the new session couldn't be stopped: then the old one stays held and the
 * record stays unfinished for the next restart's recovery.
 */
export async function concludeHandoff(
  deps: ConcludeDeps,
  source: Session,
  record: HardenHandoffRecord,
  outcome: Settled,
): Promise<boolean> {
  if (outcome === "started") {
    await deps.finish(source, record);
    return true;
  }
  if (outcome === "pending") {
    try {
      await deps.stop(record.to);
    } catch (error) {
      deps.log?.(
        `sandboxes: handoff of ${source.id}: its new session ${record.to} didn't start in time and couldn't be stopped (${errorMessage(error)}); ${source.id} stays held`,
      );
      return false;
    }
    if ((await deps.settle(record.to, 0)) === "started") {
      await deps.finish(source, record);
      return true;
    }
    deps.log?.(`sandboxes: handoff of ${source.id}: ${HARDEN_HANDOFF_TEXT.abandoned}`);
  }
  deps.book.drop(record.to);
  return true;
}

/**
 * After a restart (final review, minor 16): every handoff the last server run didn't finish ends
 * one way or the other, so an old session is never left live beside its new one.
 * - A start that was asked for and not recorded: the session it made is the one its start step
 *   wrote into the note by the start's own id (final review of the fixes, minor 11), never one
 *   guessed by its title or time; with none written, the start made none.
 * - A recorded start whose new session runs: completed (the old one read-only and archived).
 * - One whose new session failed, stopped or is gone: rolled back (the record dropped, the old
 *   session usable as it was; its pushed branch and any `wip:` commit stay).
 * - One still starting: the old session is held (no message or answer reaches it) until the new
 *   one runs or fails, then completed or rolled back; one still starting after 30 minutes is
 *   stopped before the old one is usable again (`conclude`).
 */
export async function recoverHandoffs(deps: RecoverDeps): Promise<void> {
  const { book, services, log } = deps;
  const repo = services.sessionRepo;
  for (const intent of book.starting()) {
    const recorded = book.unfinished().some((r) => r.from === intent.from);
    const source = repo.find(intent.from)?.session;
    const made = intent.to ? repo.find(intent.to)?.session : undefined;
    if (!recorded && source && made) {
      book.add({
        from: source.id,
        to: made.id,
        fromBackend: intent.fromBackend,
        toBackend: intent.toBackend,
        at: intent.at,
        done: false,
      });
    }
    book.settled(intent.from);
  }
  for (const record of book.unfinished()) {
    const source = repo.find(record.from)?.session;
    if (!source) {
      book.drop(record.to);
      continue;
    }
    const now = await deps.settle(record.to, 0);
    if (now === "started") {
      await deps.finish(source, record);
    } else if (now === "failed") {
      book.drop(record.to);
      log?.(`sandboxes: handoff of ${record.from}: its new session didn't start; rolled back`);
    } else {
      deps.inFlight.add(record.from);
      void deps
        .settle(record.to, RECOVER_WAIT_MS)
        .then((late) => deps.conclude(source, record, late))
        .then((done) => {
          if (done) deps.inFlight.delete(record.from);
        })
        .catch((error: unknown) => log?.(`sandboxes: handoff: ${errorMessage(error)}`));
    }
  }
}
