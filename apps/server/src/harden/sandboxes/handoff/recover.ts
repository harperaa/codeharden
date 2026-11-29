import type { HardenHandoffRecord, Session } from "@codeden/contracts";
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
  log?: (message: string) => void;
}

/** How long a restarted server waits for a handoff's new session to start before rolling back. */
export const RECOVER_WAIT_MS = 30 * 60_000;

/**
 * After a restart (final review, minor 16): every handoff the last server run didn't finish ends
 * one way or the other, so an old session is never left live beside its new one.
 * - A start that was asked for and not recorded: the new session is looked for (same project,
 *   provider and purpose, the title the start was asked for, made since); found, it is recorded.
 * - A recorded start whose new session runs: completed (the old one read-only and archived).
 * - One whose new session failed, stopped or is gone: rolled back (the record dropped, the old
 *   session usable as it was; its pushed branch and any `wip:` commit stay).
 * - One still starting: the old session is held (no message or answer reaches it) until the new
 *   one runs or fails, then completed or rolled back.
 */
export async function recoverHandoffs(deps: RecoverDeps): Promise<void> {
  const { book, services, log } = deps;
  const repo = services.sessionRepo;
  for (const intent of book.starting()) {
    const recorded = book.unfinished().some((r) => r.from === intent.from);
    const source = repo.find(intent.from)?.session;
    const found =
      !recorded && source?.projectId
        ? repo
            .agentsOf(source.projectId)
            .find(
              (s) =>
                s.id !== source.id &&
                s.title === intent.title &&
                s.provider === source.provider &&
                s.purpose === source.purpose &&
                s.createdAt >= intent.at,
            )
        : undefined;
    if (found && source) {
      book.add({
        from: source.id,
        to: found.id,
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
        .then(async (late) => {
          if (late === "started") await deps.finish(source, record);
          else book.drop(record.to);
        })
        .catch((error: unknown) => log?.(`sandboxes: handoff: ${errorMessage(error)}`))
        .finally(() => deps.inFlight.delete(record.from));
    }
  }
}
