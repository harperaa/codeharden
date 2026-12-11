import { z } from "zod";
import { Id, Timestamp } from "./common";
import { CloudBackendId, type CloudUsage, type SandboxSize } from "./harden-sandboxes";
import { VERCEL_DEFAULT_REGION, VERCEL_REGION_RATES } from "./harden-sandboxes-vercel";
import { UsageSource } from "./usage";

/**
 * The compute ledger (`docs/codeharden-cloud-sandboxes.md` §10.3): what cloud sandboxes cost,
 * beside upstream's token ledger. Rows live in `<home>/harden-sandboxes.db`, the fork's own
 * SQLite file, never in `codeden.db`. A cost is an estimate from the provider's reported usage
 * and the dated price table below, unless the provider reports dollars.
 */

/**
 * Where a row's cost comes from:
 * - `estimated`: a finished run's reported usage × the price table;
 * - `estimated-live`: a run still going, from its wall time and memory (CPU unknown, unless the
 *   provider reports it live);
 * - `reported`: dollars the provider reported itself;
 * - `usage-unknown`: a run that ended without its usage being read (its sandbox was removed
 *   while the provider couldn't say): its cost is the run's upper bound, every vCPU busy for its
 *   whole wall time plus its memory, never zero;
 * - `entered`: a run whose cost couldn't be bounded, booked at the figure a person entered from
 *   the provider's bill on this computer (`HardenSettleRun`).
 */
export const ComputeCostSource = z.enum([
  "estimated",
  "estimated-live",
  "reported",
  "usage-unknown",
  "entered",
]);
export type ComputeCostSource = z.infer<typeof ComputeCostSource>;

/**
 * What a ledger row pays for: a session's sandbox (its runs, and its kept disk's snapshot
 * storage, `storage:<sandbox>:<day>`); a runner image's builder run (`image-build`, the
 * Prepare step); or a runner image's snapshot storage (`image-storage`). Rows written before it
 * have none and are told apart by `computeRowKind`.
 */
export const ComputeRowKind = z.enum(["session", "image-build", "image-storage"]);
export type ComputeRowKind = z.infer<typeof ComputeRowKind>;

/**
 * One sandbox run's usage on one local day: a run that crosses midnight is split between the
 * days by its wall time, so budgets count each day's share. `id` is `<runId>@<day>`.
 */
export const ComputeUsageEntry = z.object({
  id: z.string().min(1),
  /** The provider's id of the run (or `<sandbox>:<start>` when it has none). */
  runId: z.string().min(1),
  /** The local day (in the usage settings' timezone) this share is booked to. */
  day: z.iso.date(),
  backend: CloudBackendId,
  /** The sandbox's name at its provider; never a credential. */
  sandbox: z.string().min(1),
  recordId: Id.nullable(),
  sessionId: Id.nullable(),
  projectId: Id.nullable(),
  /** Who started the session, as upstream's token ledger says it. */
  source: UsageSource.nullable(),
  runStartedAt: Timestamp,
  /** Null while the run is going. */
  runEndedAt: Timestamp.nullable(),
  wallMs: z.int().nonnegative(),
  /** Null when the provider doesn't report it (yet). */
  activeCpuMs: z.int().nonnegative().nullable(),
  memoryGbHours: z.number().nonnegative(),
  ingressBytes: z.int().nonnegative().nullable(),
  egressBytes: z.int().nonnegative().nullable(),
  costUsd: z.number().nonnegative(),
  costSource: ComputeCostSource,
  /** The price table row's date the cost was figured with; null for a reported cost. */
  priceAsOf: z.iso.date().nullable(),
  /**
   * A run still going: the most its share can cost so far (every vCPU busy for its wall time,
   * plus memory), which the spending cap counts in place of `costUsd`. Null for a finished run,
   * and for a live one whose bound can't be told (no price and no estimate from its driver):
   * the cap then can't count the backend's month at all.
   */
  boundUsd: z.number().nonnegative().nullable().default(null),
  /**
   * The part of `costUsd` that is data transfer (at the account's rate, or the region's when
   * the plan can't be read); absent on rows written before it was kept.
   */
  transferUsd: z.number().nonnegative().optional(),
  /** What the row pays for; absent on rows written before it was kept (`computeRowKind`). */
  kind: ComputeRowKind.optional(),
});
export type ComputeUsageEntry = z.infer<typeof ComputeUsageEntry>;

/**
 * What a row pays for: its `kind`, else told from the row as it was always written (a
 * `storage:` run id is storage, a runner image's when it holds no session's sandbox; a run of
 * a sandbox with no session or record is a runner image builder's).
 */
export function computeRowKind(
  row: Pick<ComputeUsageEntry, "kind" | "runId" | "sessionId" | "recordId" | "sandbox">,
): ComputeRowKind {
  if (row.kind) return row.kind;
  if (row.runId.startsWith("storage:")) {
    return row.sessionId === null && row.sandbox.startsWith("runner-image:")
      ? "image-storage"
      : "session";
  }
  return row.sessionId === null && row.recordId === null ? "image-build" : "session";
}

/**
 * One backend's list prices, dated, with where they were read. Rates are in US dollars.
 * `activeCpuHourUsd` is per hour of CPU time actually used, summed over the vCPUs.
 */
export const HardenSandboxPrice = z.object({
  backend: CloudBackendId,
  /**
   * The regions these rates are for; null for every region. A backend set to a region no row
   * covers (the provider's default included, unless a row is for every region) has no price.
   */
  regions: z.array(z.string().min(1)).nullable(),
  /** The day the prices were read from `source`. */
  asOf: z.iso.date(),
  source: z.string().min(1),
  activeCpuHourUsd: z.number().nonnegative(),
  memoryGbHourUsd: z.number().nonnegative(),
  /** Per GB of data transfer in and out; 0 where the plan includes it. */
  networkGbUsd: z.number().nonnegative(),
  /** Per sandbox made. */
  creationUsd: z.number().nonnegative(),
  /** Per GB-month of snapshots kept. */
  snapshotGbMonthUsd: z.number().nonnegative(),
});
export type HardenSandboxPrice = z.infer<typeof HardenSandboxPrice>;

/**
 * The bundled price table. Each row says when and where it was read; a backend without a row
 * has no estimate, and its spending cap then refuses new sandboxes (an unknown cost is never
 * counted as zero).
 */
export const HARDEN_SANDBOX_PRICES: readonly HardenSandboxPrice[] = [
  {
    // Not a real price: the scripted backend's, so tests and the dev preview show figures.
    backend: "fake-sandbox",
    regions: null,
    asOf: "2026-11-28",
    source: "scripted (development and tests)",
    activeCpuHourUsd: 0.1,
    memoryGbHourUsd: 0.02,
    networkGbUsd: 0.1,
    creationUsd: 0,
    snapshotGbMonthUsd: 0,
  },
  // https://vercel.com/docs/sandbox/pricing (page updated 2026-09-10, read 2026-11-28): Pro,
  // one row per region of its regional table (`VERCEL_REGION_RATES`). Active CPU and provisioned
  // memory vary by region; data transfer is included in Pro's flat-rate CDN (so 0 here;
  // Enterprise pays the region's rate); creations ($0.60 per million) and snapshot storage
  // ($0.08 per GB-month) are the same everywhere. The provider's default region is iad1, so a
  // backend set to "the provider's default" is priced as iad1 (`hardenSandboxPrice`).
  ...VERCEL_REGION_RATES.map(
    (rate): HardenSandboxPrice => ({
      backend: "vercel-sandbox",
      regions: [rate.id],
      asOf: "2026-11-28",
      source: "https://vercel.com/docs/sandbox/pricing",
      activeCpuHourUsd: rate.cpuHour,
      memoryGbHourUsd: rate.memoryGbHour,
      networkGbUsd: 0,
      creationUsd: 0.6 / 1_000_000,
      snapshotGbMonthUsd: 0.08,
    }),
  ),
];

/** The region a backend's sandboxes run in when its settings leave it to the provider. */
const PROVIDER_DEFAULT_REGION: Partial<Record<CloudBackendId, string>> = {
  "vercel-sandbox": VERCEL_DEFAULT_REGION,
};

/**
 * The bundled price of a backend's sandboxes in `region` (null: the provider's default), or
 * null when the table has no row for that region. Sizes are priced by their vCPUs and memory.
 */
export function hardenSandboxPrice(
  backend: CloudBackendId,
  region: string | null,
): HardenSandboxPrice | null {
  const where = region ?? PROVIDER_DEFAULT_REGION[backend] ?? null;
  return (
    HARDEN_SANDBOX_PRICES.find(
      (p) =>
        p.backend === backend &&
        (p.regions === null || (where !== null && p.regions.includes(where))),
    ) ?? null
  );
}

const HOUR_MS = 3_600_000;

/** GB-hours of memory for `memoryMb` held for `wallMs`. */
export function memoryGbHours(memoryMb: number, wallMs: number): number {
  return (memoryMb / 1024) * (wallMs / HOUR_MS);
}

/**
 * What a run's usage costs at `price`: active CPU, memory GB-hours and data transfer, plus one
 * creation when `created`. Figures that are unknown add nothing here; the caller marks such a
 * row `estimated-live`.
 */
export function computeCostUsd(
  usage: Pick<CloudUsage, "activeCpuMs" | "ingressBytes" | "egressBytes">,
  gbHours: number,
  price: HardenSandboxPrice,
  created = false,
): number {
  const cpu = ((usage.activeCpuMs ?? 0) / HOUR_MS) * price.activeCpuHourUsd;
  const memory = gbHours * price.memoryGbHourUsd;
  const bytes = (usage.ingressBytes ?? 0) + (usage.egressBytes ?? 0);
  const network = (bytes / 1e9) * price.networkGbUsd;
  const total = cpu + memory + network + (created ? price.creationUsd : 0);
  return Math.round(total * 1e6) / 1e6;
}

/** The data transfer part of `computeCostUsd`: in and out bytes at `price`'s rate per GB. */
export function transferCostUsd(
  usage: Pick<CloudUsage, "ingressBytes" | "egressBytes">,
  price: Pick<HardenSandboxPrice, "networkGbUsd">,
): number {
  const bytes = (usage.ingressBytes ?? 0) + (usage.egressBytes ?? 0);
  return Math.round((bytes / 1e9) * price.networkGbUsd * 1e6) / 1e6;
}

/**
 * The picker's "an hour while working": the size's every vCPU busy for an hour, plus its
 * memory. An upper bound for a working hour; an idle sandbox costs only its memory.
 */
export function hourlyEstimateUsd(size: SandboxSize, price: HardenSandboxPrice): number {
  const total =
    size.vcpus * price.activeCpuHourUsd + (size.memoryMb / 1024) * price.memoryGbHourUsd;
  return Math.round(total * 1e4) / 1e4;
}

/**
 * Whether the compute ledger can be read: `ok`; `unreadable` (the file is there but isn't a
 * ledger this build reads); `missing` (it was in use and is gone). Until it is `ok`, no new
 * sandbox starts on a backend with a spending cap, and nothing is counted as zero.
 */
export const HardenLedgerState = z.enum(["ok", "unreadable", "missing"]);
export type HardenLedgerState = z.infer<typeof HardenLedgerState>;

/**
 * `<home>/harden-sandboxes-ledger.json`, written by the server only when it makes the ledger:
 * a ledger file that is gone after it was made is `missing`, never counted as a fresh zero.
 */
export const HardenLedgerMarkerFile = z.object({
  version: z.literal(1),
  createdAt: Timestamp,
});
export type HardenLedgerMarkerFile = z.infer<typeof HardenLedgerMarkerFile>;

/** The ledger's state, as the Sandboxes page shows it. */
export const HardenLedgerStatus = z.object({
  state: HardenLedgerState,
  /** Why it can't be read and what to do; null when it is `ok`. */
  reason: z.string().nullable(),
});
export type HardenLedgerStatus = z.infer<typeof HardenLedgerStatus>;

/**
 * `POST /api/harden/sandboxes/ledger/start-over`: the new ledger's state, and what of this
 * month was carried into it from the file set aside. When that file can still be opened, each
 * backend's spending this month in it is carried as opening rows (per day, runs still going at
 * their upper bound), so the cap doesn't restart from $0; when it can't, nothing is carried
 * (`readable` false) and the month's cap counts from $0 again.
 */
export const HardenLedgerStartOver = z.object({
  ledger: HardenLedgerStatus,
  readable: z.boolean(),
  carried: z.array(z.object({ backend: CloudBackendId, monthUsd: z.number().nonnegative() })),
});
export type HardenLedgerStartOver = z.infer<typeof HardenLedgerStartOver>;

/**
 * Where a backend's month stands against its spending cap: `ok`; `warning` (80% or more);
 * `reached` (no new sandbox starts, idle ones stop); `unknown` (the ledger can't be read or the
 * backend has no price: treated as reached); `off` (no cap).
 */
export const HardenSpendState = z.enum(["ok", "warning", "reached", "unknown", "off"]);
export type HardenSpendState = z.infer<typeof HardenSpendState>;

/** The run that makes a backend's month uncountable, as the page names it. */
export const HardenUncountableRun = z.object({
  runId: z.string().min(1).max(512),
  sandbox: z.string().min(1).max(256),
  startedAt: Timestamp,
  endedAt: Timestamp,
});
export type HardenUncountableRun = z.infer<typeof HardenUncountableRun>;

/** A backend's spending this month (the usage settings' timezone) against its cap. */
export const HardenBackendSpend = z.object({
  backend: CloudBackendId,
  /** The month's first day, `YYYY-MM-01`. */
  month: z.iso.date(),
  /**
   * Null when it can't be counted. Runs still going are counted at their upper bound
   * (`ComputeUsageEntry.boundUsd`), so the cap is checked against the most they can have cost.
   */
  monthUsd: z.number().nonnegative().nullable(),
  /** Some of `monthUsd` is the upper bound of runs still going (it is an estimate either way). */
  liveBound: z.boolean().default(false),
  capUsd: z.number().positive().nullable(),
  state: HardenSpendState,
  /** Why new sandboxes are refused, or the warning; null when `ok` or `off`. */
  reason: z.string().nullable(),
  /**
   * A finished run this month whose cost can't be priced or bounded, so the month is `unknown`;
   * null when there is none. The page offers to book it at the figure from the provider's bill
   * (`HardenSettleRun`, this computer only); it is never counted as zero.
   */
  uncountableRun: HardenUncountableRun.nullable().default(null),
});
export type HardenBackendSpend = z.infer<typeof HardenBackendSpend>;

/**
 * `POST /api/harden/sandboxes/ledger/settle` (this computer only): book a finished run whose cost
 * can't be bounded at what the provider billed for it, as the person read it from their bill.
 * Its rows become `entered`, and the month counts again.
 */
export const HardenSettleRun = z.object({
  backend: CloudBackendId,
  runId: z.string().min(1).max(512),
  amountUsd: z.number().nonnegative().max(100_000),
});
export type HardenSettleRun = z.infer<typeof HardenSettleRun>;

/** `GET /api/harden/sandboxes/compute`: inclusive local days, optionally one project. */
export const HardenComputeQuery = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  projectId: Id.optional(),
});
export type HardenComputeQuery = z.infer<typeof HardenComputeQuery>;

/** One line of the compute report: a session, a project or who started the work. */
export const HardenComputeLine = z.object({
  key: z.string(),
  label: z.string(),
  runs: z.int().nonnegative(),
  wallMs: z.int().nonnegative(),
  costUsd: z.number().nonnegative(),
  /** Some of it is a live estimate of a run still going. */
  live: z.boolean(),
  /**
   * A session's (or project's, or starter's) line, or a runner image's: its preparations and
   * its snapshot storage, which no session pays for. Absent: `session`.
   */
  kind: z.enum(["session", "image"]).optional(),
  /** The part of `costUsd` that is data transfer; absent: none. */
  transferUsd: z.number().nonnegative().optional(),
  /** The part of `costUsd` that is snapshot storage (a kept disk or an image); absent: none. */
  storageUsd: z.number().nonnegative().optional(),
});
export type HardenComputeLine = z.infer<typeof HardenComputeLine>;

/** The Usage page's compute section. Every figure is an estimate unless `reported`. */
export const HardenComputeReport = z.object({
  query: HardenComputeQuery,
  ledger: HardenLedgerStatus,
  totalUsd: z.number().nonnegative(),
  /** All of it is estimated (no provider reported dollars). */
  estimated: z.boolean(),
  bySession: z.array(HardenComputeLine),
  byProject: z.array(HardenComputeLine),
  bySource: z.array(HardenComputeLine),
});
export type HardenComputeReport = z.infer<typeof HardenComputeReport>;
