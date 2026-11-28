import type { CloudSandboxSummary, RunnerRecord, Session } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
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
 * sweep never deletes a sandbox; the Sandboxes page lists it as an orphan, to delete by
 * upstream's archive rule. One made in the last ten minutes, or whose start holds a slot, is
 * left alone: its runner record may not exist yet. Returns the names it stopped.
 */
export async function sweepOrphans(deps: SweepDeps): Promise<string[]> {
  const { sandboxes } = deps;
  const stopped: string[] = [];
  for (const backend of await sandboxes.cloud.all()) {
    if ((await sandboxes.config.missing(backend.driver)).length > 0) continue;
    let list: CloudSandboxSummary[];
    try {
      list = await backend.driver.list();
    } catch (error) {
      deps.log?.(`sandboxes: sweep can't list ${backend.id}: ${errorMessage(error)}`);
      continue;
    }
    const records = sandboxes.records();
    for (const s of list) {
      if (s.state !== "running") continue;
      if (deps.now() - Date.parse(s.createdAt) < GRACE_MS) continue;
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
  return stopped;
}
