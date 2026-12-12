import {
  type CloudSandboxSummary,
  hardenSandboxRefFor,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { type CloudExecutionBackend, SIGN_IN_TEST_PROJECT } from "./backend";
import type { HardenSandboxService } from "./wrapper";

/** A sandbox made this recently may not have its runner record yet: the sweep leaves it. */
const GRACE_MS = 10 * 60_000;

export interface SweepDeps {
  sandboxes: HardenSandboxService;
  session: (id: string) => Session | undefined;
  now: () => number;
  /** Stop one, keeping its disk (the lifecycle's own stop). */
  stop: (
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord | undefined,
  ) => Promise<void>;
  log?: (message: string) => void;
}

/**
 * The orphan sweep (`docs/codeharden-cloud-sandboxes.md` §10.1), on start and hourly: every
 * running sandbox a backend lists as this install's (by its install label) that no live session
 * uses (no runner record, or its session is gone or archived) is stopped. Its disk is kept: the
 * sweep never deletes a session's sandbox; the Sandboxes page lists it as an orphan, to delete by
 * upstream's archive rule. The one exception is a sign-in test's throwaway sandbox (labelled
 * `SIGN_IN_TEST_PROJECT`, review fixes 2): it holds no one's work and is removed. One made in
 * the last ten minutes, or whose start holds a slot, is left alone: its runner record may not
 * exist yet. Returns the names it stopped or removed.
 */
export async function sweepOrphans(deps: SweepDeps): Promise<string[]> {
  const { sandboxes } = deps;
  const stopped: string[] = [];
  const removed: string[] = [];
  for (const backend of await sandboxes.cloud.all()) {
    // Its sign-in lives in the OS keychain, which can refuse to be read (a Linux machine with
    // no Secret Service answers "PermissionDenied"): that backend is skipped, never the server.
    let missing: unknown[];
    try {
      missing = await sandboxes.config.missing(backend.driver);
    } catch (error) {
      deps.log?.(`sandboxes: sweep can't read ${backend.id}'s sign-in: ${errorMessage(error)}`);
      continue;
    }
    if (missing.length > 0) continue;
    let list: CloudSandboxSummary[];
    try {
      list = await backend.listOwn();
    } catch (error) {
      deps.log?.(`sandboxes: sweep can't list ${backend.id}: ${errorMessage(error)}`);
      continue;
    }
    const records = sandboxes.records();
    removed.push(...(await reclaimAbandoned(deps, backend, list)));
    for (const s of list) {
      if (backend.created?.isAbandoned(s.name)) continue;
      if (deps.now() - Date.parse(s.createdAt) < GRACE_MS) continue;
      if (s.projectId === SIGN_IN_TEST_PROJECT) {
        if (await removeSignInSandbox(deps, backend, s)) removed.push(s.name);
        continue;
      }
      if (s.state !== "running") continue;
      if (s.sessionId && sandboxes.capacity.holding(backend.id, s.sessionId)) continue;
      const record = records.find(
        (r) => r.backend === backend.id && r.sandboxRef === s.name && r.state !== "deleted",
      );
      const session = record?.sessionId ? deps.session(record.sessionId) : undefined;
      const live =
        !!record && !!session && !session.archivedAt && session.runnerId === record.runnerId;
      if (live) continue;
      try {
        await deps.stop(backend, s, record);
        stopped.push(s.name);
      } catch (error) {
        deps.log?.(`sandboxes: sweep can't stop ${s.name}: ${errorMessage(error)}`);
      }
    }
  }
  if (stopped.length > 0) {
    deps.log?.(`sandboxes: the sweep stopped ${stopped.length} with no live session`);
  }
  if (removed.length > 0) {
    deps.log?.(`sandboxes: the sweep removed ${removed.length} left by a sign-in test`);
  }
  return [...stopped, ...removed];
}

/**
 * A create that failed or outlived its deadline (review of C7, I2): removed as soon as a listing
 * shows it (the lifecycle's minute tick and the sweep both ask; final review, the late-create
 * residual), its run booked first; nobody's work is in it. Returns the names removed.
 */
export async function reclaimAbandoned(
  deps: Pick<SweepDeps, "sandboxes" | "log">,
  backend: CloudExecutionBackend,
  list: CloudSandboxSummary[],
): Promise<string[]> {
  const removed: string[] = [];
  for (const s of list) {
    if (!backend.created?.isAbandoned(s.name)) continue;
    if (await removeSignInSandbox(deps, backend, s)) {
      backend.created.delete(s.name);
      removed.push(s.name);
      deps.log?.(`sandboxes: removed ${s.name}, made after its create was given up`);
    }
  }
  return removed;
}

/**
 * A sign-in test's throwaway sandbox its test couldn't remove (F7): it holds no one's work, so
 * the sweep removes it with its disk, booking its last run first. True when it is gone.
 */
async function removeSignInSandbox(
  deps: Pick<SweepDeps, "sandboxes" | "log">,
  backend: CloudExecutionBackend,
  s: CloudSandboxSummary,
): Promise<boolean> {
  try {
    await deps.sandboxes.cloud.finish(backend, s.name, undefined, undefined, {
      since: Date.parse(s.createdAt),
    });
    await backend.remove(hardenSandboxRefFor(backend.id, s.name));
    return true;
  } catch (error) {
    deps.log?.(`sandboxes: sweep can't remove ${s.name}: ${errorMessage(error)}`);
    return false;
  }
}
