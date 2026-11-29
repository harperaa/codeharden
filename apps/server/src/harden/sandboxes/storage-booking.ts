import {
  type CloudSandboxSummary,
  type ComputeUsageEntry,
  HARDEN_SANDBOX_PRICES,
  hardenSandboxPrice,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { dayKey } from "../../services/usage/aggregate";
import type { CloudExecutionBackend } from "./backend";
import type { ComputeLedger } from "./compute";
import type { CloudStoredSnapshot } from "./driver";

/**
 * Snapshot storage in the compute ledger (`docs/codeharden-cloud-sandboxes.md` §10.3; review of
 * C7, I3). A persistent sandbox keeps its disk in a snapshot at every stop (the 5-minute stops
 * make that the usual state), and each region's runner image is a snapshot too; providers bill
 * them by the GB-month. Once an hour, each snapshot the backend stores for this install is booked
 * as a whole day's share (a GB-month is taken as 30 days) for every day from its making (at most
 * 31 days back) that has no row yet, today included, at the size its provider reports, or its
 * upper bound when it doesn't say: never zero. A day is booked once, whole, so storage is never
 * counted below what it can have cost. Rows: run id `storage:<snapshot>:<day>`, cost only.
 */

const DAY_MS = 24 * 3_600_000;
const GB = 1e9;
/** How far back a snapshot's days are filled in (a month's cap and reports). */
const BACKFILL_DAYS = 31;

/** The GB-month rate of storage in `region`: the price table's, else the backend's highest. */
function rateFor(backend: CloudExecutionBackend, region: string | null): number | null {
  const exact = hardenSandboxPrice(backend.id, region);
  if (exact) return exact.snapshotGbMonthUsd;
  const rows = HARDEN_SANDBOX_PRICES.filter((p) => p.backend === backend.id);
  return rows.length > 0 ? Math.max(...rows.map((p) => p.snapshotGbMonthUsd)) : null;
}

/** The days from `from` to `to` (both `YYYY-MM-DD`), in order. */
function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

export interface StorageBookingDeps {
  ledger: ComputeLedger;
  now: () => number;
  log?: (message: string) => void;
}

/** Book `backend`'s stored snapshots up to today; returns the rows written. Never throws. */
export async function bookStorage(
  deps: StorageBookingDeps,
  backend: CloudExecutionBackend,
): Promise<number> {
  const storage = backend.driver.storage;
  if (!storage) return 0;
  try {
    const own = await backend.listOwn();
    const byName = new Map(own.map((s) => [s.name, s]));
    const stored = await storage.call(
      backend.driver,
      own.map((s) => s.name),
    );
    const tz = deps.ledger.timezone();
    const today = dayKey(deps.now(), tz);
    const earliest = dayKey(deps.now() - (BACKFILL_DAYS - 1) * DAY_MS, tz);
    const booked = new Set(
      deps.ledger.db
        .rows({ backend: backend.id, fromDay: earliest })
        .filter((r) => r.runId.startsWith("storage:"))
        .map((r) => r.runId),
    );
    const rows: ComputeUsageEntry[] = [];
    for (const snap of stored) {
      if (snap.sandbox !== null && !byName.has(snap.sandbox)) continue;
      const rate = rateFor(backend, snap.region);
      if (rate === null) continue;
      const made = dayKey(snap.createdAt || deps.now(), tz);
      // The later of its making and the earliest day filled in (dates as `YYYY-MM-DD` sort).
      const from = [made, earliest].sort()[1] ?? earliest;
      for (const day of daysBetween(from, today)) {
        const runId = `storage:${snap.id}:${day}`;
        if (booked.has(runId) && day !== today) continue;
        rows.push(storageRow(backend, snap, byName.get(snap.sandbox ?? ""), day, rate));
      }
    }
    if (rows.length > 0)
      deps.ledger.db.replaceRuns(
        rows.map((r) => r.runId),
        rows,
      );
    return rows.length;
  } catch (error) {
    deps.log?.(
      `sandboxes: ${backend.id}'s snapshot storage not booked now: ${errorMessage(error)}`,
    );
    return 0;
  }
}

function storageRow(
  backend: CloudExecutionBackend,
  snap: CloudStoredSnapshot,
  owner: CloudSandboxSummary | undefined,
  day: string,
  rate: number,
): ComputeUsageEntry {
  const bytes = snap.bytes ?? snap.boundBytes;
  const cost = Math.round(((bytes / GB) * rate * 1e6) / 30) / 1e6;
  return {
    id: `storage:${snap.id}:${day}`,
    runId: `storage:${snap.id}:${day}`,
    day,
    backend: backend.id,
    sandbox: snap.sandbox ?? `runner-image:${snap.region ?? "default"}`,
    recordId: owner?.recordId ?? null,
    sessionId: owner?.sessionId ?? null,
    projectId: owner?.projectId ?? null,
    source: null,
    runStartedAt: `${day}T00:00:00.000Z`,
    runEndedAt: `${day}T23:59:59.999Z`,
    wallMs: 0,
    activeCpuMs: 0,
    memoryGbHours: 0,
    ingressBytes: null,
    egressBytes: null,
    costUsd: cost,
    costSource: "estimated",
    priceAsOf: hardenSandboxPrice(backend.id, snap.region)?.asOf ?? null,
    boundUsd: null,
  };
}
