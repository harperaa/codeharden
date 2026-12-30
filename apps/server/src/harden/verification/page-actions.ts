import type {
  DashboardMergeAckId,
  Project,
  VerificationAcceptRequest,
  VerificationCheckName,
  VerificationEscape,
  VerificationEscapeRequest,
  VerificationOverride,
  VerificationPage,
  VerificationPageDays,
  VerificationPrRuns,
} from "@codeden/contracts";
import { conflict, errorMessage, notFound } from "../../services/errors";
import { isTrustedAuthor, trustedLogins } from "../../services/factory/trust";
import { intakeFigures } from "./intake";
import { emptyIntakeState, withoutHead } from "./intake-state";
import { latestEscapes, type MeasureRows } from "./measures";
import type { VerifiedPr } from "./merge-order";
import { seenToolsCached } from "./outside-tools";
import { buildPage, emptyExtra, pageExtra, pageRows, windowStart } from "./page";
import type { VerificationPorts } from "./ports";
import { type VerificationRecordDb, VerificationRecordUnavailable } from "./record-db";
import type { Recorder } from "./recorder";
import { notPassedOn } from "./run-end";
import type { VerificationSettingsStore } from "./settings";
import { sizeAllowances } from "./size-allowance";
import { emptyTracked, type TrackedProject, type Tracker } from "./track/tracker";

/**
 * What the Verification page reads and the facts its actions record
 * (`docs/codeharden-verification-design.md` §3.3 "Escapes" and "Overrides", §3.5, phase 3a).
 */

/** The label a `regression` issue carries (compared without case). */
export const REGRESSION_LABEL = "regression";
/** How long a `regression` issue's pull request that wasn't an escape yet isn't asked again. */
export const REGRESSION_RECHECK_MS = 60 * 60_000;

export interface PageCtx {
  ports: VerificationPorts;
  db: VerificationRecordDb;
  recorder: Recorder;
  settings: VerificationSettingsStore;
  modeActive(projectId: string): boolean;
  /** The mode as chosen, or its default (`mode-choice.ts`). */
  mode(projectId: string): boolean;
  /** What is followed on GitHub (`track/`); null: nothing is. */
  tracker: Tracker | null;
  /**
   * False once a new record was started after this context was made: a write waiting on GitHub
   * then lands in nothing, never in the replacement record.
   */
  live(): boolean;
  /** Open pull requests verified on their current head, with their files (the merge order). */
  verified?(projectId: string): VerifiedPr[];
}

/** Whether a `regression` issue's escape against this pull request is in the record already. */
function issueEscapeRecorded(
  db: VerificationRecordDb,
  projectId: string,
  issue: number,
  prNumber: number,
): boolean {
  return db
    .records({ projectId, kinds: ["escape.recorded"] })
    .some(
      (r) =>
        r.kind === "escape.recorded" &&
        r.payload.source === "issue" &&
        r.payload.ref === issue &&
        r.payload.prNumber === prNumber,
    );
}

/** The page: every GitHub project, from the record's rows; empty while the record can't be used. */
export function pageOf(ctx: PageCtx, days: VerificationPageDays): VerificationPage {
  const { ports, db } = ctx;
  const status = db.status();
  const projects = ports.projects().filter((p) => ports.github.isGithubProject(p.id));
  let usable = status.state === "ok";
  let reason = status.reason;
  const merges = usable
    ? projects.flatMap((p) =>
        ports.github
          .merges(p.id)
          .map((m) => ({ projectId: p.id, prNumber: m.number, at: m.mergedAt })),
      )
    : [];
  let rows: MeasureRows = {
    runs: [],
    checks: [],
    fixes: [],
    overrides: [],
    escapes: [],
    merges: [],
  };
  let extra = emptyExtra();
  let intake = { skipped: 0, state: emptyIntakeState() };
  const tracked = new Map<string, TrackedProject>();
  if (usable) {
    // `status()` doesn't decode rows: a row this build can't read surfaces only here.
    // Kept only when every read succeeds: an unreadable record shows no figures at all.
    try {
      const nextRows = pageRows(db, merges);
      const nextIntake = intakeFigures(db);
      const nextExtra = pageExtra(db, nextIntake.skipped);
      const from = windowStart(ports.now(), days);
      for (const p of projects) {
        if (ctx.tracker) tracked.set(p.id, ctx.tracker.view(p.id, from));
      }
      extra = nextExtra;
      rows = nextRows;
      intake = nextIntake;
    } catch (error) {
      if (!(error instanceof VerificationRecordUnavailable)) throw error;
      tracked.clear();
      usable = false;
      reason = error.message;
    }
  }
  return buildPage({
    days,
    now: ports.now(),
    record: reason,
    rows,
    extra,
    projects: projects.map((p) => ({
      id: p.id,
      mode: ctx.mode(p.id),
      tracked: tracked.get(p.id) ?? emptyTracked(),
      active: ctx.modeActive(p.id) && usable,
      openPrs: new Set(ports.github.openPrs(p.id).map((o) => o.number)),
      fixLimit: ports.tuning(p.id).maxFixAttempts,
      confirmedTools: ctx.settings.project(p.id).outsideReviewers.names,
      seenTools: seenToolsCached(ports, p.id),
      factoryWithoutHead: withoutHead(intake.state, p.id),
      verified: usable ? (ctx.verified?.(p.id) ?? []) : [],
    })),
  });
}

/** A pull request's runs, oldest first, each with its checks and fix rounds. */
export function prRunsOf(
  db: VerificationRecordDb,
  projectId: string,
  prNumber: number,
): VerificationPrRuns {
  const records = db.records({ projectId });
  const fixes = records.flatMap((r) =>
    (r.kind === "fix.started" || r.kind === "fix.finished") && r.payload.prNumber === prNumber
      ? [r.payload]
      : [],
  );
  // A fix round's rows: the last one recorded for each round stands.
  const lastFix = new Map(fixes.map((f) => [f.id, f]));
  const runs = db.runs({ projectId, prNumber });
  // The preflights of the session that opened it whose next pull request from that session is
  // this one (§3.5; the same link the Caught before figure makes).
  const first = runs.find((r) => r.origin === "verification");
  const session = first?.prSession.sessionId ?? null;
  const sessionRuns = session
    ? db
        .runs({ projectId })
        .filter((r) => r.origin === "verification" && r.prSession.sessionId === session)
        .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
    : [];
  const preflights = session
    ? db
        .preflights({ sessionId: session })
        .filter(
          (p) =>
            p.projectId === projectId &&
            sessionRuns.find((r) => Date.parse(r.startedAt) >= Date.parse(p.startedAt))
              ?.prNumber === prNumber,
        )
        .map((run) => ({ run, checks: db.preflightChecks(run.id) }))
    : [];
  return {
    projectId,
    prNumber,
    runs: runs.map((run) => ({
      run,
      checks: db.checks({ projectId, runId: run.id }),
      fixes: [...lastFix.values()].filter((f) => f.runId === run.id),
    })),
    overrides: records.flatMap((r) =>
      r.kind === "override.recorded" && r.payload.prNumber === prNumber ? [r.payload] : [],
    ),
    escapes: latestEscapes(records).filter((e) => e.prNumber === prNumber),
    preflights,
    sizeAllowances: sizeAllowances(db, projectId).filter((a) => a.prNumber === prNumber),
  };
}

/**
 * A person accepts the latest run's head although it didn't pass (this computer only; the route
 * refuses another device). Only that exact head, and only once it ended needing a
 * person, failed or not verified: a running, passed or older head is refused. A second accept of the same head returns
 * the first.
 */
export function acceptHead(ctx: PageCtx, req: VerificationAcceptRequest): VerificationOverride {
  const run = ctx.db.runs({ projectId: req.projectId, prNumber: req.prNumber }).at(-1);
  if (!run) throw notFound(`#${req.prNumber} has no verification run.`, "verification_no_run");
  if (run.headSha !== req.headSha) {
    throw conflict(
      `#${req.prNumber} has a newer verified head since you looked. Nothing was accepted; look again.`,
      "head_changed",
    );
  }
  if (!["needs_person", "failed", "not_verified"].includes(run.state)) {
    throw conflict(
      run.state === "running"
        ? `#${req.prNumber} is still being verified. Nothing was accepted.`
        : `#${req.prNumber}'s latest run ended ${run.state}: there is nothing to accept.`,
      "verification_not_acceptable",
    );
  }
  const earlier = ctx.db
    .records({ projectId: req.projectId, kinds: ["override.recorded"] })
    .flatMap((r) => (r.kind === "override.recorded" ? [r.payload] : []))
    .find((o) => o.kind === "accept" && o.prNumber === req.prNumber && o.headSha === run.headSha);
  if (earlier) return earlier;
  return ctx.recorder.override(run, "accept", notPassedOn(ctx.db, run.id), req.reason);
}

/** A person records an escape against a merged pull request the record verified. */
export async function personEscape(
  ctx: PageCtx,
  req: VerificationEscapeRequest,
): Promise<VerificationEscape> {
  const runs = ctx.db.runs({ projectId: req.projectId, prNumber: req.prNumber });
  if (!runs.some((r) => r.state === "passed")) {
    throw conflict(
      `#${req.prNumber} was never verified, so a problem after it can't count as an escape.`,
      "verification_not_verified",
    );
  }
  const merged = await ctx.ports.github.mergedPr(req.projectId, req.prNumber);
  if (!merged) {
    throw conflict(`#${req.prNumber} isn't merged.`, "verification_not_merged");
  }
  if (!ctx.live()) {
    throw conflict(
      "A new verification record was started meanwhile. Nothing was recorded; try again.",
      "verification_record_changed",
    );
  }
  return ctx.recorder.escapeOf({
    projectId: req.projectId,
    prNumber: req.prNumber,
    mergeSha: merged.mergeSha,
    source: "person",
    ref: null,
    shouldHaveCaught: req.shouldHaveCaught,
    cause: req.cause,
    note: req.note,
  });
}

/** `#n` references in an issue's title and body. */
export function namedNumbers(text: string): number[] {
  return [...new Set([...text.matchAll(/(?:^|[^\w&])#(\d{1,7})\b/g)].map((m) => Number(m[1])))];
}

/**
 * Escapes from `regression` issues: an open issue labelled `regression`, opened by an author the
 * project trusts (the factory's rule), that names a merged pull request with a passed run, is an
 * escape against it, recorded once per issue and pull request. `asked` remembers pull requests
 * that weren't one yet (not merged), so GitHub isn't asked about them every pass.
 */
export async function regressionEscapes(
  ctx: PageCtx,
  project: Project,
  asked: Map<string, number>,
): Promise<number> {
  const { ports, db } = ctx;
  const issues = ports.github.regressionIssues(project.id);
  if (issues.length === 0) return 0;
  const trusted = trustedLogins(project.factoryLimits, await ports.github.viewerLogin());
  const recorded = new Set(
    db
      .records({ projectId: project.id, kinds: ["escape.recorded"] })
      .flatMap((r) =>
        r.kind === "escape.recorded" && r.payload.source === "issue"
          ? [`${r.payload.ref}:${r.payload.prNumber}`]
          : [],
      ),
  );
  const now = ports.now().getTime();
  let count = 0;
  for (const issue of issues) {
    if (!isTrustedAuthor(issue.author, trusted)) continue;
    for (const target of namedNumbers(`${issue.title}\n${issue.body}`)) {
      const key = `${issue.number}:${target}`;
      if (target === issue.number || recorded.has(key)) continue;
      const seen = asked.get(`${project.id}:${key}`);
      if (seen !== undefined && now - seen < REGRESSION_RECHECK_MS) continue;
      const runs = db.runs({ projectId: project.id, prNumber: target });
      if (!runs.some((r) => r.state === "passed")) continue;
      try {
        const merged = await ports.github.mergedPr(project.id, target);
        if (!merged) {
          asked.set(`${project.id}:${key}`, now);
          continue;
        }
        // Asked again right before the (synchronous) append: a new record started meanwhile
        // gets nothing, and an overlapping pass that recorded this pair first wins.
        if (!ctx.live() || issueEscapeRecorded(db, project.id, issue.number, target)) continue;
        ctx.recorder.escapeOf({
          projectId: project.id,
          prNumber: target,
          mergeSha: merged.mergeSha,
          source: "issue",
          ref: issue.number,
          shouldHaveCaught: "unknown",
          cause: "other",
          note: `Regression issue #${issue.number}: ${issue.title}`,
        });
        recorded.add(key);
        count += 1;
      } catch (error) {
        ports.log(`verification: regression #${issue.number}: ${errorMessage(error)}`);
      }
    }
  }
  return count;
}

/** What each Dashboard acknowledgement vouches for, as a check; an untrusted author is none. */
const ACK_CHECK: Record<DashboardMergeAckId, VerificationCheckName | null> = {
  protected_files: "protected_paths",
  large_change: "size",
  no_tests: "tests",
  untrusted_author: null,
};

/**
 * A Dashboard merge a person acknowledged reasons for: recorded as an `acknowledge` override when
 * the record knows the pull request (a run of it exists), once per merged head.
 */
export function recordAcknowledged(
  ctx: Pick<PageCtx, "db" | "recorder">,
  projectId: string,
  prNumber: number,
  headSha: string,
  ids: readonly DashboardMergeAckId[],
): VerificationOverride | null {
  if (ids.length === 0 || ctx.db.status().state !== "ok") return null;
  if (ctx.db.runs({ projectId, prNumber }).length === 0) return null;
  const checks = [
    ...new Set(
      ids.flatMap((id) => (ACK_CHECK[id] ? [ACK_CHECK[id] as VerificationCheckName] : [])),
    ),
  ];
  return ctx.recorder.override(
    { projectId, prNumber, headSha },
    "acknowledge",
    checks,
    `Acknowledged on the Dashboard: ${[...ids].sort().join(", ")}`,
  );
}
