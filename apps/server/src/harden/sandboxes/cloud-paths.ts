import {
  type CloudBackendId,
  hardenSandboxRefFor,
  isCloudBackendId,
  type RunnerRecord,
  type SandboxRef,
  type Session,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import { listRunnerRecords } from "../../events/runner-projection";
import { checkClone, deletedMessage, keptOutcome } from "../../execution/clone-check";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import type { CloudSandboxes } from "./cloud-sandboxes";

/**
 * Two of the cloud sandboxes' paths that resume or remove a sandbox outside a turn: reattach
 * after a server restart, and the release of an archived session's sandbox
 * (`docs/codeharden-cloud-sandboxes.md` §5.3, §10.1). Both resume only through the gate a start
 * passes (`CloudSandboxes.admit`), and a removal books the sandbox's last run first.
 */

const unavailable = (backend: string) => `The ${backend} backend isn't available on this server`;

/**
 * A create that failed or outlived its deadline (review of C7, I2): the provider may have made
 * the sandbox anyway, or still be making it. Its name is marked abandoned in the backend's book,
 * then whatever exists by it is booked (its run, never as zero) and removed now; the sweep removes
 * it again if it shows up later. Never throws.
 */
export async function reclaimCreate(
  cloud: CloudSandboxes,
  backend: CloudExecutionBackend,
  recordId: string,
  session: Session,
  since: number,
): Promise<void> {
  const name = backend.driver.nameFor?.(recordId);
  if (!name) return;
  backend.created?.abandon(name);
  try {
    await cloud.finish(backend, name, undefined, session, { since });
    await backend.driver.remove(name);
  } catch (error) {
    cloud.deps.log?.(
      `sandboxes: ${name} (a failed create) not removed yet: ${errorMessage(error)}`,
    );
  }
}

/**
 * After a server restart: link again to every cloud sandbox that wasn't deleted. A running one
 * is linked and counted against its backend's concurrency cap at once. A stopped one is resumed
 * (with its runner) only through the gate: never one the lifecycle stopped on purpose, none at
 * all while the ledger's marks can't be read, and none past the spending cap or while spending
 * can't be counted; those stay stopped, unlinked, with the reason in their session's timeline
 * (`cloud.held`), and the next message wakes them once the gate allows. A sandbox that is gone
 * marks its runner deleted. The client then resumes the runner's journal from its ack position.
 */
export async function reattachCloud(cloud: CloudSandboxes): Promise<void> {
  const { deps } = cloud;
  const records = listRunnerRecords(deps.db).filter(
    (r) => isCloudBackendId(r.backend) && r.state !== "deleted" && r.sandboxRef,
  );
  // Sandboxes the lifecycle stopped on purpose stay stopped: the next message wakes them.
  let marks: Set<string> | null;
  let marksProblem: string | null = null;
  try {
    marks = new Set(deps.ledgerDb.marks().map((m) => `${m.backend}/${m.sandbox}`));
  } catch (error) {
    // Which were stopped on purpose can't be told: nothing stopped is resumed (fails closed).
    marks = null;
    marksProblem = errorMessage(error);
  }
  const hold = (record: RunnerRecord, reason: string) => {
    if (record.sessionId) cloud.held.push({ sessionId: record.sessionId, reason });
    deps.log?.(`sandboxes: ${record.sandboxRef} left stopped: ${reason}`);
  };
  for (const record of records) {
    if (deps.hub.client(record.id)) continue;
    if (marks?.has(`${record.backend}/${record.sandboxRef}`)) continue;
    const id = record.backend as CloudBackendId;
    const backend = await cloud.backend(id);
    if (!backend) {
      deps.log?.(`sandboxes: ${record.id} needs ${id}, which this server can't drive`);
      continue;
    }
    const ref = hardenSandboxRefFor(id, record.sandboxRef as string);
    try {
      const state = await backend.state(ref);
      if (state === null) {
        deps.log?.(`sandboxes: ${ref.container} is gone; runner ${record.id} deleted`);
        await deps.hub.remove(record.id, { deleted: true });
        continue;
      }
      if (state === "exited") {
        if (marks === null) {
          hold(record, deps.caps.refusal(backend) ?? marksProblem ?? "the ledger can't be read");
          continue;
        }
        const key = `reattach-${record.id}`;
        const refused = cloud.admit(backend, key);
        if (refused) {
          hold(record, refused.reason);
          continue;
        }
        try {
          await backend.start(ref);
        } finally {
          deps.capacity.release(id, key);
        }
      }
      if (state === "running" || state === "exited") {
        deps.capacity.setRunning(id, ref.container, true);
      }
    } catch (error) {
      // The provider isn't reachable now: link anyway, the client retries until it is.
      deps.log?.(`sandboxes: checking ${ref.container}: ${errorMessage(error)}`);
    }
    const client = cloud.addRunner(backend, record.id, ref, record);
    client
      .start()
      .catch((error: unknown) => deps.log?.(`sandboxes: ${record.id}: ${errorMessage(error)}`));
  }
}

/**
 * Upstream's container backend for the clone check, with its `start` through the gate: the
 * check resumes a stopped sandbox only when a start may run now.
 */
function gatedForCheck(cloud: CloudSandboxes, backend: CloudExecutionBackend, key: string) {
  return {
    state: (ref: SandboxRef) => backend.state(ref),
    start: async (ref: SandboxRef) => {
      cloud.assertAdmitted(backend, key);
      try {
        await backend.start(ref);
      } finally {
        cloud.deps.capacity.release(backend.id, key);
      }
    },
  };
}

/**
 * Remove an archived session's cloud sandbox, with upstream's rule (#337): uncommitted
 * changes, unpushed commits and stashes keep it unless `force`, and so does a clone that can't
 * be checked. A stopped sandbox is resumed to check it only through the gate; refused, it is
 * kept with the reason. Before it is removed its last run is booked.
 */
export async function releaseCloud(
  cloud: CloudSandboxes,
  session: Session,
  record: RunnerRecord,
  opts: { force: boolean },
): Promise<WorktreeCleanupOutcome> {
  const { deps } = cloud;
  const id = record.backend as CloudBackendId;
  const backend = await cloud.backend(id);
  if (!backend) return { status: "failed", message: `${unavailable(id)}, so it can't remove it` };
  const ref = hardenSandboxRefFor(id, record.sandboxRef as string);
  const key = `check-${record.id}`;
  // A sandbox the lifecycle stopped has no link: link again so its clone can be checked.
  if (!opts.force && !deps.hub.client(record.id)) {
    const state = await backend.state(ref).catch(() => null);
    const refused = state === "exited" ? cloud.admit(backend, key) : null;
    if (refused) {
      return {
        status: "failed",
        message: `${refused.reason}, so its clone couldn't be checked. The sandbox and its disk were kept.`,
      };
    }
    try {
      await cloud.relink(backend, record, { resume: state === "exited" });
    } catch (error) {
      deps.log?.(`sandboxes: waking ${ref.container} to check it: ${errorMessage(error)}`);
    } finally {
      deps.capacity.release(id, key);
    }
  }
  const check = await checkClone({
    runner: deps.hub.forRunnerId(session.runnerId as string),
    docker: gatedForCheck(cloud, backend, key),
    ref,
    cwd: session.cwd,
    wakeMs: opts.force ? 0 : (deps.connectTimeoutMs ?? 120_000),
  });
  if (!opts.force) {
    const kept = keptOutcome(check);
    if (kept) {
      deps.log?.(`sandboxes: kept ${ref.container} of session ${session.id}: ${kept.message}`);
      return kept;
    }
  }
  try {
    await deps.hub.remove(record.id);
    await cloud.finish(backend, ref.container, record, session, {
      stoppedOnPurpose: cloud.markedStopped(id, ref.container) === true,
    });
    await backend.remove(ref);
  } catch (error) {
    return { status: "failed", message: errorMessage(error) };
  }
  deps.capacity.setRunning(id, ref.container, false);
  await deps.hub.remove(record.id, { deleted: true });
  const deleted = deletedMessage(check);
  deps.log?.(
    `sandboxes: removed ${ref.container} with session ${session.id}${deleted ? ` (${deleted})` : ""}`,
  );
  return {
    status: "removed",
    message: deleted,
    ...(check.kind === "work" ? { unpushed: check.work } : {}),
  };
}
