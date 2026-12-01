import type {
  CloudBackendSettings,
  CloudCapabilities,
  CloudSandboxSummary,
  CloudUsage,
  ComputeRowKind,
  RunnerRecord,
  Session,
  UsageSource,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import type { ComputeLedger, RunBooking } from "./compute";
import type { SandboxNotes } from "./notes";

/** A run's id in the ledger: the sandbox and when the run started. */
export function runIdOf(sandbox: string, startedAt: string): string {
  return `${sandbox}:${startedAt}`;
}

/** A run must be this long before its hourly rate is judged. */
const WARN_AFTER_MS = 10 * 60_000;
const HOUR = 3_600_000;

export interface UsageBookingDeps {
  ledger: ComputeLedger;
  notes: () => SandboxNotes | null;
  sourceOf: (session: Session) => UsageSource | null;
  now: () => number;
  log?: (message: string) => void;
}

/** Who a run belongs to, as its rows say. */
type Owner = Pick<
  RunBooking,
  "backend" | "sandbox" | "recordId" | "sessionId" | "projectId" | "source"
>;

/**
 * How a sandbox's last run is finished before its removal: `since` when the ledger has nothing
 * of it, `stoppedOnPurpose` when the lifecycle booked its stop, `kind` when it isn't a
 * session's sandbox (a runner image's builder).
 */
export interface FinishOptions {
  since?: number;
  stoppedOnPurpose?: boolean;
  kind?: ComputeRowKind;
}

/** A provider's run start may be stamped this long before the sandbox's own (`covers`). */
const START_SLACK_MS = 2 * 60_000;

/** Whether a finished run covers a live row that started at `at`. */
function covers(run: { startedAt: string; endedAt: string }, at: number): boolean {
  return at >= Date.parse(run.startedAt) - START_SLACK_MS && at <= Date.parse(run.endedAt);
}

/**
 * What a live run has used, as far as the provider reports it while the run goes
 * (`CloudCapabilities.usage`): a figure reported only after a run is unknown until then. A
 * sandbox's summary carries its totals over every run (Vercel's `totalActiveCpuDurationMs`), so
 * a woken sandbox's live run otherwise took the CPU and transfer of the runs before it, which
 * are booked already.
 */
export function liveUsage(usage: CloudUsage, timing: CloudCapabilities["usage"]): CloudUsage {
  return {
    activeCpuMs: timing.activeCpu === "live" ? usage.activeCpuMs : null,
    wallMs: usage.wallMs,
    ingressBytes: timing.network === "live" ? usage.ingressBytes : null,
    egressBytes: timing.network === "live" ? usage.egressBytes : null,
  };
}

/** The largest size a backend offers: a run whose size isn't known is bounded at it. */
function largest(backend: CloudExecutionBackend): { vcpus: number; memoryMb: number } {
  const sizes = backend.driver.capabilities().sizes;
  return {
    vcpus: Math.max(...sizes.map((s) => s.vcpus)),
    memoryMb: Math.max(...sizes.map((s) => s.memoryMb)),
  };
}

/**
 * Books each sandbox's runs into the compute ledger (§10.3): its finished runs once each, with
 * the usage the provider reported, and the run still going as a live estimate (with its upper
 * bound, which the spending cap counts) that a finished run replaces. Before a sandbox is
 * removed its last run is finished here (`finish`); one whose usage can't be read is booked
 * "usage unknown" at its upper bound, never as zero. Warns a session's timeline once per run
 * when it costs more an hour than the backend's warning (§14, question 3).
 */
export class UsageBooking {
  private readonly warned = new Set<string>();
  /** Live runs of drivers that report no finished runs: finished from here when they stop. */
  private readonly open = new Map<string, RunBooking>();
  /** The region each sandbox reported last, by name (the ledger's rows don't keep one). */
  private readonly regions = new Map<string, string>();
  /** What a sandbox's runs pay for, when it isn't a session's (a runner image's builder). */
  private readonly kinds = new Map<string, ComputeRowKind>();

  constructor(private readonly deps: UsageBookingDeps) {}

  private owner(
    backend: CloudExecutionBackend,
    sandbox: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    s?: CloudSandboxSummary,
  ): Owner {
    return {
      backend: backend.id,
      sandbox,
      recordId: record?.id ?? s?.recordId ?? null,
      sessionId: session?.id ?? record?.sessionId ?? s?.sessionId ?? null,
      projectId: session?.projectId ?? record?.projectId ?? s?.projectId ?? null,
      source: session ? this.deps.sourceOf(session) : null,
    };
  }

  /** Book what the sandbox reports; true when anything was written. Never throws. */
  async book(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord | undefined,
    session: Session | undefined,
  ): Promise<boolean> {
    try {
      return await this.write(backend, s, record, session);
    } catch (error) {
      this.deps.log?.(`sandboxes: booking ${s.name}: ${errorMessage(error)}`);
      return false;
    }
  }

  /** `book`, throwing what went wrong (the ledger or the provider). */
  private async write(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord | undefined,
    session: Session | undefined,
  ): Promise<boolean> {
    const { driver } = backend;
    const kind = this.kinds.get(s.name);
    if (s.region) this.regions.set(s.name, s.region);
    const size =
      s.vcpus !== null && s.memoryMb !== null
        ? { vcpus: s.vcpus, memoryMb: s.memoryMb }
        : largest(backend);
    const sized = {
      ...this.owner(backend, s.name, record, session, s),
      memoryMb: s.memoryMb ?? size.memoryMb,
      region: s.region,
      boundHourlyUsd: backend.hourlyUpperUsd(size, s.region),
      // Data transfer at the account's own rate when its plan charges for it (review of C7, M6).
      transferGbUsd: driver.transferGbUsd?.(s.region) ?? null,
      ...(kind ? { kind } : {}),
    };
    let wrote = false;
    const finished = driver.runs ? await driver.runs(s.name) : [];
    const ids = finished.map((r) => runIdOf(s.name, r.startedAt));
    const done = this.deps.ledger.db.finishedRuns(ids);
    finished.forEach((run, i) => {
      const runId = ids[i] as string;
      if (done.has(runId)) return;
      this.deps.ledger.book({
        ...sized,
        runId,
        startedAt: Date.parse(run.startedAt),
        endedAt: Date.parse(run.endedAt),
        usage: run.usage,
        reportedCostUsd: run.costUsd,
        created: i === 0,
      });
      this.open.delete(runId);
      wrote = true;
    });
    // A live row the provider's finished run now covers is that run: the live row's id is the
    // sandbox's run start as its summary says it, which a provider may stamp a moment apart
    // from the run's own start (Vercel: the sandbox's `statusUpdatedAt` against the session's
    // `startedAt`), so it isn't replaced by id. Left, it counted the run twice, and the cap
    // counted it as live for good.
    const current =
      s.state === "running" && s.runStartedAt ? runIdOf(s.name, s.runStartedAt) : null;
    if (finished.length > 0) {
      const superseded = this.deps.ledger.db
        .rows({ backend: backend.id, sandbox: s.name })
        .filter(
          (r) =>
            r.runEndedAt === null &&
            r.runId !== current &&
            finished.some((run) => covers(run, Date.parse(r.runStartedAt))),
        )
        .map((r) => r.runId);
      if (superseded.length > 0) {
        this.deps.ledger.db.replaceRuns([...new Set(superseded)], []);
        for (const id of superseded) this.open.delete(id);
        wrote = true;
      }
    }
    // A driver that reports no finished runs: its last live run ends when it is seen stopped.
    if (!driver.runs && s.state !== "running") {
      for (const [runId, run] of this.open) {
        if (run.sandbox !== s.name || run.backend !== backend.id) continue;
        this.deps.ledger.book({ ...run, endedAt: this.deps.now() });
        this.open.delete(runId);
        wrote = true;
      }
    }
    if (s.state === "running" && s.runStartedAt) {
      const live: RunBooking = {
        ...sized,
        runId: runIdOf(s.name, s.runStartedAt),
        startedAt: Date.parse(s.runStartedAt),
        endedAt: null,
        usage: liveUsage(s.usage, driver.capabilities().usage),
        // Dollars the provider reports while the run goes are its own, not an estimate.
        reportedCostUsd: s.costSource === "reported" ? s.costUsd : null,
        created: finished.length === 0,
        asOf: this.deps.now(),
      };
      this.deps.ledger.book(live);
      if (!driver.runs) this.open.set(live.runId, live);
      wrote = true;
    }
    return wrote;
  }

  /**
   * The sandbox is about to be removed: book its last run as finished. It is stopped first, so
   * its provider ends the run and reports it. When the sandbox or its usage can't be read, the
   * runs the ledger has as still going (or, with none, the time since `since`) are booked
   * finished as "usage unknown" at their upper bound. Never throws.
   */
  async finish(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    opts: FinishOptions = {},
  ): Promise<void> {
    if (opts.kind) this.kinds.set(name, opts.kind);
    try {
      await this.finishRun(backend, name, record, session, opts);
    } finally {
      this.kinds.delete(name);
    }
  }

  private async finishRun(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    opts: { since?: number; stoppedOnPurpose?: boolean },
  ): Promise<void> {
    try {
      let s = await backend.driver.get(name);
      if (s?.state === "running") {
        await backend.driver.stop(name);
        s = await backend.driver.get(name);
      }
      if (s) {
        await this.write(backend, s, record, session);
        if (s.state !== "running") return;
      }
    } catch (error) {
      this.deps.log?.(`sandboxes: the last run of ${name} can't be read: ${errorMessage(error)}`);
    }
    try {
      this.bookUnknown(backend, name, record, session, opts);
    } catch (error) {
      this.deps.log?.(`sandboxes: booking ${name}'s last run: ${errorMessage(error)}`);
    }
  }

  /** Runs that ended unread: booked finished at their upper bound (`usage-unknown`). */
  private bookUnknown(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    opts: { since?: number; stoppedOnPurpose?: boolean },
  ): void {
    const rows = this.deps.ledger.db.rows({ backend: backend.id, sandbox: name });
    const open = new Map<string, number>();
    for (const r of rows) {
      if (r.runEndedAt === null) open.set(r.runId, Date.parse(r.runStartedAt));
    }
    // The run's own region (F3): its live row's, else where the backend puts new sandboxes.
    // Booking it with no region left a backend priced by region without a bound.
    const region = this.regions.get(name) ?? backend.placement(1, 1).region;
    if (open.size === 0) {
      // Nothing booked as going. A sandbox the lifecycle stopped had its last run booked then.
      if (opts.stoppedOnPurpose) return;
      const lastEnd = Math.max(
        ...rows.map((r) => (r.runEndedAt ? Date.parse(r.runEndedAt) : 0)),
        record ? Date.parse(record.createdAt) : 0,
        opts.since ?? 0,
      );
      if (lastEnd <= 0) return;
      open.set(`${name}:unread:${new Date(lastEnd).toISOString()}`, lastEnd);
    }
    const size = largest(backend);
    const now = this.deps.now();
    for (const [runId, startedAt] of open) {
      this.deps.ledger.book({
        ...this.owner(backend, name, record, session),
        runId,
        startedAt,
        endedAt: Math.max(startedAt, now),
        memoryMb: size.memoryMb,
        region,
        boundHourlyUsd: backend.hourlyUpperUsd(size, region),
        usageUnknown: true,
        usage: { activeCpuMs: null, wallMs: null, ingressBytes: null, egressBytes: null },
        reportedCostUsd: null,
        created: false,
        ...(this.kinds.has(name) ? { kind: this.kinds.get(name) } : {}),
      });
      this.open.delete(runId);
      this.deps.log?.(`sandboxes: ${name}'s last run was booked at its upper bound (unread)`);
    }
  }

  /** Warn the session once a run costs `hourlyWarnUsd` an hour or more. Never throws. */
  warnHourly(
    s: CloudSandboxSummary,
    session: Session,
    settings: Pick<CloudBackendSettings, "hourlyWarnUsd">,
  ): void {
    const warnAt = settings.hourlyWarnUsd;
    if (warnAt === null || !s.runStartedAt) return;
    const runId = runIdOf(s.name, s.runStartedAt);
    if (this.warned.has(runId)) return;
    let cost: { costUsd: number; wallMs: number };
    try {
      cost = this.deps.ledger.runCost(runId);
    } catch {
      return;
    }
    if (cost.wallMs < WARN_AFTER_MS) return;
    const perHour = cost.costUsd / (cost.wallMs / HOUR);
    if (perHour < warnAt) return;
    this.warned.add(runId);
    this.deps.notes()?.add(session.id, {
      event: "hourly_warning",
      level: "warning",
      message: `This session's sandbox is costing about $${perHour.toFixed(2)} an hour (estimated), at or over the $${warnAt.toFixed(2)} warning set in Settings › Sandboxes.`,
    });
  }
}
