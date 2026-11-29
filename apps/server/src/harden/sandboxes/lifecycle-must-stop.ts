import type { RunnerRecord, Session } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import { MUST_STOP_BOOK_UNREADABLE, type MustStopBook } from "./must-stop";
import type { SandboxNoteEvent } from "./notes";

/** A provider state that ends the run a rule lives in. */
const ENDED = new Set(["stopped", "failed", "gone"]);

export interface MustStopDeps {
  book: MustStopBook | undefined;
  recordOf(backend: CloudExecutionBackend, name: string): RunnerRecord | undefined;
  session(id: string): Session | undefined;
  stop(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    event: SandboxNoteEvent,
    why?: string,
  ): Promise<void>;
  /** Its stop is confirmed: its lane opens again (`PolicyLanes.reopen`). */
  confirmed(backend: CloudExecutionBackend, name: string): void;
  log?: (message: string) => void;
}

/**
 * The minute tick's retry of the sandboxes that must stop on `backend` (final review, I-B):
 * each is stopped again until its provider reports it stopped or gone, which alone takes it out
 * of the book. One that can't even be asked about stays, and is tried at the next tick. Returns
 * whether any was stopped now. Never throws.
 */
export async function retryMustStop(
  deps: MustStopDeps,
  backend: CloudExecutionBackend,
): Promise<boolean> {
  const { book } = deps;
  if (!book) return false;
  let stopped = false;
  for (const entry of book.all().filter((e) => e.backend === backend.id)) {
    try {
      const now = await backend.driver.get(entry.name);
      if (!now || ENDED.has(now.state)) {
        book.done(backend.id, entry.name);
        deps.confirmed(backend, entry.name);
        continue;
      }
      const record = deps.recordOf(backend, entry.name);
      const session = record?.sessionId ? deps.session(record.sessionId) : undefined;
      await deps.stop(backend, entry.name, record, session, "policy_stop", entry.reason);
      const after = await backend.driver.get(entry.name);
      if (!after || ENDED.has(after.state)) {
        book.done(backend.id, entry.name);
        deps.confirmed(backend, entry.name);
        stopped = true;
      } else {
        book.tried(backend.id, entry.name, `still ${after.state} after the stop`);
      }
    } catch (error) {
      book.tried(backend.id, entry.name, errorMessage(error));
      deps.log?.(`sandboxes: ${entry.name} must stop; stopping it failed: ${errorMessage(error)}`);
    }
  }
  if (book.suspect(backend.id)) stopped = (await stopRecorded(deps, book, backend)) || stopped;
  return stopped;
}

/**
 * The book can't be trusted for `backend` (its file was unreadable; final review of the fixes,
 * minor 1): what it held isn't known, so every sandbox the server's own records name there is
 * stopped. Once a pass finds every one of them stopped or gone (after the file was repaired),
 * the backend is cleared. Returns whether any was stopped now.
 */
async function stopRecorded(
  deps: MustStopDeps,
  book: MustStopBook,
  backend: CloudExecutionBackend,
): Promise<boolean> {
  const named = new Set(book.all().map((e) => `${e.backend}/${e.name}`));
  const names = [...new Set(backend.recordedNames?.() ?? [])].filter(
    (name) => !named.has(`${backend.id}/${name}`),
  );
  let stopped = false;
  let all = true;
  for (const name of names) {
    try {
      const now = await backend.driver.get(name);
      if (!now || ENDED.has(now.state)) continue;
      const record = deps.recordOf(backend, name);
      const session = record?.sessionId ? deps.session(record.sessionId) : undefined;
      await deps.stop(backend, name, record, session, "policy_stop", MUST_STOP_BOOK_UNREADABLE);
      const after = await backend.driver.get(name);
      if (after && !ENDED.has(after.state)) all = false;
      else stopped = true;
    } catch (error) {
      all = false;
      deps.log?.(
        `sandboxes: ${name}: stopping it while the must-stop record is unreadable failed: ${errorMessage(error)}`,
      );
    }
  }
  if (all && !book.all().some((e) => e.backend === backend.id)) book.cleared(backend.id);
  return stopped;
}
