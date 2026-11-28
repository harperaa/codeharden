import type {
  CloudBackendSettings,
  CloudSandboxSummary,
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

export interface UsageBookingDeps {
  ledger: ComputeLedger;
  notes: () => SandboxNotes | null;
  sourceOf: (session: Session) => UsageSource | null;
  now: () => number;
  log?: (message: string) => void;
}

/**
 * Books each sandbox's runs into the compute ledger (§10.3): its finished runs once each, with
 * the usage the provider reported, and the run still going as a live estimate that a finished
 * run replaces. Warns a session's timeline once per run when it costs more an hour than the
 * backend's warning (§14, question 3).
 */
export class UsageBooking {
  private readonly warned = new Set<string>();
  /** Live runs of drivers that report no finished runs: finished from here when they stop. */
  private readonly open = new Map<string, RunBooking>();

  constructor(private readonly deps: UsageBookingDeps) {}

  /** Book what the sandbox reports; true when anything was written. Never throws. */
  async book(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord | undefined,
    session: Session | undefined,
  ): Promise<boolean> {
    const { driver } = backend;
    const owner = {
      backend: backend.id,
      sandbox: s.name,
      recordId: record?.id ?? s.recordId,
      sessionId: session?.id ?? s.sessionId,
      projectId: session?.projectId ?? s.projectId,
      source: session ? this.deps.sourceOf(session) : null,
      memoryMb: s.memoryMb ?? 0,
    };
    try {
      let wrote = false;
      const finished = driver.runs ? await driver.runs(s.name) : [];
      const ids = finished.map((r) => runIdOf(s.name, r.startedAt));
      const done = this.deps.ledger.db.finishedRuns(ids);
      finished.forEach((run, i) => {
        const runId = ids[i] as string;
        if (done.has(runId)) return;
        this.deps.ledger.book({
          ...owner,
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
          ...owner,
          runId: runIdOf(s.name, s.runStartedAt),
          startedAt: Date.parse(s.runStartedAt),
          endedAt: null,
          usage: s.usage,
          reportedCostUsd: null,
          created: finished.length === 0,
          asOf: this.deps.now(),
        };
        this.deps.ledger.book(live);
        if (!driver.runs) this.open.set(live.runId, live);
        wrote = true;
      }
      return wrote;
    } catch (error) {
      this.deps.log?.(`sandboxes: booking ${s.name}: ${errorMessage(error)}`);
      return false;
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
    const perHour = cost.costUsd / (cost.wallMs / 3_600_000);
    if (perHour < warnAt) return;
    this.warned.add(runId);
    this.deps.notes()?.add(session.id, {
      event: "hourly_warning",
      level: "warning",
      message: `This session's sandbox is costing about $${perHour.toFixed(2)} an hour (estimated), at or over the $${warnAt.toFixed(2)} warning set in Settings › Sandboxes.`,
    });
  }
}
