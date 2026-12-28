import {
  type ComputeUsageEntry,
  computeRowKind,
  type HardenComputeLine,
  type HardenComputeQuery,
  type HardenComputeReport,
  type UsageSource,
} from "@codeden/contracts";

/**
 * The Usage page's compute section from the ledger's rows (`docs/codeharden-cloud-sandboxes.md`
 * §10.3): per session, project and who started the work; a runner image's rows (its
 * preparations, its storage) are lines of their own after those, since no session, project or
 * starter paid for them. Each line names the parts of its cost that are data transfer and
 * snapshot storage. Pure.
 */

export interface ComputeReportNames {
  session: (id: string) => string | null;
  project: (id: string) => string | null;
  source: (source: UsageSource) => string;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Snapshot storage, a session's kept disk or a runner image (`storage-booking.ts`). */
export const isStorageRow = (r: ComputeUsageEntry) => r.runId.startsWith("storage:");

/** A runner image's line for its row; null for a session's row. */
function imageLine(r: ComputeUsageEntry): [string, string] | null {
  const kind = computeRowKind(r);
  if (kind === "image-build") return ["image:prepare", "Runner image: preparing"];
  if (kind === "image-storage") {
    const region = r.sandbox.startsWith("runner-image:")
      ? r.sandbox.slice("runner-image:".length)
      : null;
    return [
      `image:storage:${region ?? ""}`,
      region ? `Runner image: storage (${region})` : "Runner image: storage",
    ];
  }
  return null;
}

function group(
  rows: ComputeUsageEntry[],
  keyOf: (r: ComputeUsageEntry) => [string, string],
): HardenComputeLine[] {
  const lines = new Map<string, HardenComputeLine & { ids: Set<string> }>();
  for (const r of rows) {
    const image = imageLine(r);
    const [key, label] = image ?? keyOf(r);
    const line = lines.get(key) ?? {
      key,
      label,
      runs: 0,
      wallMs: 0,
      costUsd: 0,
      live: false,
      kind: image ? ("image" as const) : ("session" as const),
      transferUsd: 0,
      storageUsd: 0,
      ids: new Set<string>(),
    };
    // A storage row is a day of a snapshot kept, not a run.
    if (isStorageRow(r)) line.storageUsd = round6((line.storageUsd ?? 0) + r.costUsd);
    else line.ids.add(r.runId);
    line.runs = line.ids.size;
    line.wallMs += r.wallMs;
    line.costUsd = round6(line.costUsd + r.costUsd);
    line.transferUsd = round6((line.transferUsd ?? 0) + (r.transferUsd ?? 0));
    line.live ||= r.costSource === "estimated-live";
    lines.set(key, line);
  }
  const rank = (l: HardenComputeLine) => (l.kind === "image" ? 1 : 0);
  return [...lines.values()]
    .map(({ ids: _ids, ...line }) => line)
    .sort((a, b) => rank(a) - rank(b) || b.costUsd - a.costUsd || a.label.localeCompare(b.label));
}

/** The report of `rows` (already the query's days and project). */
export function computeReport(
  rows: ComputeUsageEntry[],
  query: HardenComputeQuery,
  names: ComputeReportNames,
): Omit<HardenComputeReport, "ledger"> {
  return {
    query,
    totalUsd: round6(rows.reduce((a, r) => a + r.costUsd, 0)),
    estimated: rows.every((r) => r.costSource !== "reported"),
    bySession: group(rows, (r) => [
      r.sessionId ?? `sandbox:${r.sandbox}`,
      (r.sessionId && names.session(r.sessionId)) ?? r.sandbox,
    ]),
    byProject: group(rows, (r) => [
      r.projectId ?? "none",
      (r.projectId && names.project(r.projectId)) ?? "No project",
    ]),
    bySource: group(rows, (r) => [r.source ?? "unknown", r.source ? names.source(r.source) : "—"]),
  };
}
