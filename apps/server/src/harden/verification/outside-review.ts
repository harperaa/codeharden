import { randomUUID } from "node:crypto";
import type {
  VerificationCause,
  VerificationFinding,
  VerificationFixRound,
} from "@codeden/contracts";
import type { HeadChecks } from "./ci";
import type { OutsideAlert, OutsideComment, OutsideRead, VerificationPorts } from "./ports";
import type { PrRun, VerificationRecordDb } from "./record-db";

/**
 * Outside review tools' findings (`docs/codeharden-verification-design.md` §3.3, "Findings"; §3.1,
 * "Fix rounds"): a confirmed tool's review comments and code scanning alerts, recorded as
 * findings and moved on by what code can read (a later commit touching their lines, a resolved
 * thread, a fixed or dismissed alert). Only names a person confirmed count. A tool's text is data:
 * stored, never put into a prompt.
 */

/** Code scanning severities that fail `security` and start an alert run after a pass. */
const HIGH = new Set(["high", "critical"]);

/** Commit pairs whose compare is kept in memory at most. */
const MAX_COMPARES = 50;

/**
 * Outside findings a dispatched fix round carried, by id, from the round records: a round
 * recorded `not_sent` was released, so what it named was never carried. By occurrence: an alert
 * GitHub reopened after the round (a settled finding open again) is a new occurrence, which that
 * round never carried.
 */
export function carriedByRounds(
  db: VerificationRecordDb,
  projectId: string,
  prNumber: number,
): Set<string> {
  const records = db
    .records({
      projectId,
      kinds: ["fix.started", "fix.finished", "finding.recorded", "finding.changed"],
    })
    .filter((r) => (r.payload as { prNumber?: number }).prNumber === prNumber);
  const released = new Set<string>();
  for (const r of records) {
    if (r.kind === "fix.finished" && r.payload.outcome === "not_sent") released.add(r.payload.id);
  }
  // In record order: a round adds what it named. A later change that hands the finding on takes
  // it back out: into `listed_for_person` (a person is now owed a report, which the round's
  // dispatch never was), or into `open` (GitHub reopened it, or raised it again).
  const carried = new Set<string>();
  const stateNow = new Map<string, VerificationFinding["state"]>();
  for (const r of records) {
    if (r.kind === "fix.started" && !released.has(r.payload.id)) {
      for (const id of (r.payload as VerificationFixRound).findings) carried.add(id);
    }
    if (r.kind === "finding.recorded" || r.kind === "finding.changed") {
      const f = r.payload as VerificationFinding;
      const before = stateNow.get(f.id);
      if (before && before !== f.state && (f.state === "open" || f.state === "listed_for_person"))
        carried.delete(f.id);
      stateNow.set(f.id, f.state);
    }
  }
  return carried;
}

/**
 * GitHub's open alerts of the confirmed tools, by link: an alert is judged by GitHub's current
 * answer for the pull request's ref, whichever head it was first recorded on. The one live set
 * the security check and a run's report both read.
 */
export function liveAlertUrls(read: OutsideRead, names: readonly string[]): Set<string> {
  return new Set(
    read.alerts
      .filter((x) => x.state === "open" && confirmedTool(names, [x.tool]))
      .map((x) => x.url),
  );
}

/** The confirmed name one of the candidates matches (case aside); null when none does. */
export function confirmedTool(
  names: readonly string[],
  candidates: ReadonlyArray<string | null>,
): string | null {
  for (const c of candidates) {
    const key = c ? toolKey(c) : "";
    const hit = key ? names.find((n) => toolKey(n) === key) : undefined;
    if (hit) return hit;
  }
  return null;
}

/**
 * A name as compared: case aside and without a trailing `[bot]`, which GitHub adds to an app's
 * login on REST but not on GraphQL, so `review-bot[bot]` and `review-bot` are one tool.
 */
const toolKey = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/** §3.3's table: a scanner alert tagged `security` or with a severity, else `other`. */
export function alertCause(tags: readonly string[], severity: string | null): VerificationCause {
  return tags.some((t) => t.toLowerCase() === "security") || severity
    ? "security_concern"
    : "other";
}

const isHigh = (severity: string | null | undefined) => HIGH.has((severity ?? "").toLowerCase());

/** An alert as one project's pull request sees it: the key of its severity reads. */
const alertKey = (projectId: string, prNumber: number, url: string) =>
  `${projectId}:${prNumber}:${url}`;

/** A code scanner alert whose rule is `high` or `critical`. */
export function isHighAlert(f: Pick<VerificationFinding, "source" | "severity">): boolean {
  return f.source === "outside_review" && isHigh(f.severity);
}

/**
 * Whether a file's patch (`from...to`) changes any line in `start..end` of the old side: a
 * removed line there, or a line added between two lines of the range.
 */
export function patchTouches(patch: string, start: number, end: number): boolean {
  // The old side's number of the next line the patch reaches; 0 before the first hunk.
  let old = 0;
  for (const line of patch.split("\n")) {
    const hunk = line.match(/^@@ -(\d+)/);
    if (hunk) {
      old = Number(hunk[1]);
      continue;
    }
    if (old === 0) continue;
    if (line.startsWith("-")) {
      if (old >= start && old <= end) return true;
      old += 1;
    } else if (line.startsWith("+")) {
      // Added before old line `old`, so after `old - 1`: inside only when both are.
      if (old - 1 >= start && old <= end) return true;
    } else old += 1;
  }
  return false;
}

/**
 * Whether every confirmed tool has reported on the head: its check runs there have concluded, or,
 * for a tool without a check run, it has commented on the head.
 */
export function toolsReported(
  names: readonly string[],
  head: string,
  checks: HeadChecks,
  comments: readonly OutsideComment[],
): boolean {
  return names.every((name) => {
    const runs = checks.runs.filter((r) => confirmedTool([name], [r.app, r.name]));
    if (runs.length > 0) return runs.every((r) => r.status === "completed");
    return comments.some((c) => c.commit === head && confirmedTool([name], [c.author]));
  });
}

/** Per tool: its findings, and the addressed (corrections), possibly addressed and dismissed ones. */
export function outsideCounts(findings: readonly VerificationFinding[]) {
  const out = new Map<
    string,
    { findings: number; addressed: number; possiblyAddressed: number; dismissed: number }
  >();
  for (const f of findings) {
    if (f.source !== "outside_review" || !f.tool) continue;
    const c = out.get(f.tool) ?? { findings: 0, addressed: 0, possiblyAddressed: 0, dismissed: 0 };
    c.findings += 1;
    if (f.state === "addressed") c.addressed += 1;
    if (f.state === "possibly_addressed") c.possiblyAddressed += 1;
    if (f.state === "dismissed") c.dismissed += 1;
    out.set(f.tool, c);
  }
  return Object.fromEntries(out);
}

const settled = (f: VerificationFinding) => f.state === "addressed" || f.state === "dismissed";

/**
 * Whether a later head's change to its lines may make it `possibly_addressed`. One listed for a
 * person waits until a report naming it was delivered (a claim still in flight isn't delivery):
 * being touched must not take it out of the report.
 */
const touchable = (f: VerificationFinding) =>
  f.state === "open" ||
  (f.state === "listed_for_person" && !awaitingReport(f) && !claims.has(f.id));

type FindingPatch = Partial<
  Pick<
    VerificationFinding,
    "state" | "touchedBy" | "confirmedBy" | "dismissedReason" | "reportedAt"
  >
>;

/**
 * Change a finding as the record has it now, never as an earlier read of it had it: it is read
 * again first, so a person's confirmation, or a `touchedBy`, written since that read is kept.
 * `when` is asked of the current finding; null when it says no (nothing is written).
 */
export function changeFinding(
  db: VerificationRecordDb,
  now: () => Date,
  f: VerificationFinding,
  patch: FindingPatch,
  when: (current: VerificationFinding) => boolean = () => true,
): VerificationFinding | null {
  const current = db
    .findings({ projectId: f.projectId, prNumber: f.prNumber })
    .find((x) => x.id === f.id);
  // Not in the record (a new record started meanwhile): nothing of the old one is written.
  if (!current || !when(current)) return null;
  const next = { ...current, ...patch };
  db.append({
    projectId: f.projectId,
    at: now().toISOString(),
    kind: "finding.changed",
    payload: next,
  });
  return next;
}

/** One send's claim on findings: `token` is its own, so it releases only what it claimed. */
export interface ReportClaim {
  token: symbol;
  findings: VerificationFinding[];
}

/** Which send holds each finding's claim now, by finding id (in this process). */
const claims = new Map<string, symbol>();

/**
 * Findings whose `reportedAt` should have been cleared and couldn't be (a refused write while a
 * claim was given back or undone), by id (in this process): no report reached them, so they stay
 * due for one, whatever their `reportedAt` says.
 */
const owedRelease = new Set<string>();

/** Whether no report reached this finding yet: `reportedAt` unset, or its release still owed. */
export const awaitingReport = (f: Pick<VerificationFinding, "id" | "reportedAt">) =>
  f.reportedAt === null || owedRelease.has(f.id);

/** Clear `reportedAt`; a refused write leaves the finding owed its release, so it stays due. */
function release(db: VerificationRecordDb, now: () => Date, f: VerificationFinding): void {
  try {
    changeFinding(db, now, f, { reportedAt: null });
    owedRelease.delete(f.id);
  } catch {
    owedRelease.add(f.id);
  }
}

/**
 * Claim findings for a report before it is sent (`reportedAt`), so two passes never both tell
 * the PM of one finding. `endReport` closes the claim: kept when the report went out, given back
 * for the next pass when it didn't. All or nothing: a refused write undoes the claims made before
 * it and claims nothing, so no finding is left marked reported without a claim holding it.
 */
export function claimReport(
  db: VerificationRecordDb,
  now: () => Date,
  findings: readonly VerificationFinding[],
): ReportClaim {
  const token = Symbol("report");
  const at = now().toISOString();
  const claimed: VerificationFinding[] = [];
  try {
    for (const f of findings) {
      if (claims.has(f.id)) continue;
      const next = changeFinding(db, now, f, { reportedAt: at }, awaitingReport);
      if (next) claimed.push(next);
    }
  } catch {
    for (const f of claimed) release(db, now, f);
    return { token, findings: [] };
  }
  for (const f of claimed) {
    claims.set(f.id, token);
    owedRelease.delete(f.id);
  }
  return { token, findings: claimed };
}

/**
 * Close a claim. Not delivered: each finding is given back, but only while this claim still holds
 * it: one given back already (a reopened alert) and claimed by another send stays that send's. A
 * refused write on one finding never stops the others, and that one stays due for a report.
 */
export function endReport(
  db: VerificationRecordDb,
  now: () => Date,
  claim: ReportClaim,
  delivered: boolean,
): void {
  for (const f of claim.findings) {
    if (claims.get(f.id) !== claim.token) continue;
    claims.delete(f.id);
    if (!delivered) release(db, now, f);
  }
}

/**
 * Where an outside finding stands when it is recorded or reopened against `run`: carried by the
 * run (`open`), or listed for a person. One on another head than `run`'s (another run's, or a
 * commit no run had) is never carried by `run`'s round; a late one never starts a round, a high
 * alert aside, which waits for its alert run.
 */
function openState(
  f: Pick<VerificationFinding, "headSha" | "severity">,
  run: PrRun,
  late: boolean,
): "open" | "listed_for_person" {
  // By head, not by run: an alert first seen on this head under an earlier run (one an alert run
  // superseded) is still this head's.
  if (f.headSha !== run.headSha) return "listed_for_person";
  return late && !isHighAlert({ source: "outside_review", severity: f.severity })
    ? "listed_for_person"
    : "open";
}

export class OutsideReview {
  /** Compares already made, by `<finding>:<head>`: each is asked once. */
  private readonly compared = new Set<string>();
  /** GitHub's compares read so far, by `<repository>:<from>...<to>`, oldest first. */
  private readonly compares = new Map<string, Map<string, string | null>>();
  /** Background comparisons in flight, by `<project>:<number>:<head>`. */
  private readonly touching = new Set<string>();
  /**
   * GitHub's last-read severity of each alert (the record keeps intake's), by project, pull
   * request and link (`alertKey`): two projects on one repository have findings of their own.
   */
  private readonly severityNow = new Map<string, string | null>();
  /**
   * Alerts raised to high or critical since the read before, by `alertKey`, until the rise is
   * acted on (a listed finding reopened) or GitHub lowers them again.
   */
  private readonly risen = new Set<string>();

  constructor(
    private readonly ports: VerificationPorts,
    private readonly db: VerificationRecordDb,
  ) {}

  /**
   * Read the pull request's outside reviews and bring its findings up to date against `run`'s
   * head. `late`: the run has ended, so a new finding is listed for a person instead of carried
   * in a round. Returns the read, the high or critical alerts first seen now, and the findings
   * first seen now that were listed for a person. `live` is asked after every wait on GitHub and
   * before anything is written: when it says no (the run was let go, a new record started),
   * nothing more is recorded, so nothing of the old record lands in a new file. `tools` is read
   * after GitHub answers. The line comparisons for older findings go on in the background, so a
   * slow one never holds a run's step (it waits only up to `waitForReviewMinutes`) or a pass; one
   * not finished is asked again on a later pass.
   */
  async sync(
    run: PrRun,
    tools: readonly string[] | (() => readonly string[]),
    late: boolean,
    live: () => boolean = () => true,
  ): Promise<{
    read: OutsideRead;
    names: readonly string[];
    newHigh: VerificationFinding[];
    listed: VerificationFinding[];
  }> {
    const current = () => (typeof tools === "function" ? tools() : tools);
    const none = {
      read: { comments: [], alerts: [], unread: [] },
      names: [],
      newHigh: [],
      listed: [],
    };
    if (current().length === 0) return none;
    const read = await this.ports.github.outside(run.projectId, run.prNumber);
    if (!live()) return none;
    // The tools confirmed now, after GitHub answered: one a person unconfirmed meanwhile records
    // and selects nothing more (what it recorded before stays as history).
    const names = current();
    if (names.length === 0) return { ...none, read };
    const known = new Map(
      this.db
        .findings({ projectId: run.projectId, prNumber: run.prNumber })
        .filter((f) => f.source === "outside_review" && f.url)
        .map((f) => [f.url as string, f]),
    );
    // GitHub's severity now, apart from the one recorded at intake: an alert raised to high or
    // critical calls for its run; the record keeps what was first read. A rise is judged against
    // the previous read (intake's before the first), so each rise counts once, a drop and a rise
    // again included, and an alert that stays high isn't taken up again on every pass.
    const key = (url: string) => alertKey(run.projectId, run.prNumber, url);
    for (const a of read.alerts) {
      if (!confirmedTool(names, [a.tool])) continue;
      const k = key(a.url);
      // First read (nothing recorded yet): intake itself, no rise.
      const before = this.severityNow.has(k)
        ? (this.severityNow.get(k) ?? null)
        : (known.get(a.url) ?? a).severity;
      if (isHigh(a.severity) && !isHigh(before)) this.risen.add(k);
      if (!isHigh(a.severity)) this.risen.delete(k);
      this.severityNow.set(k, a.severity);
    }
    const newHigh: VerificationFinding[] = [];
    const recorded: VerificationFinding[] = [];
    const unsettled = (x: VerificationFinding) => !settled(x);
    for (const c of read.comments) {
      const tool = confirmedTool(names, [c.author]);
      if (!tool) continue;
      const seen = known.get(c.url);
      // A thread already resolved when first read is recorded addressed: nothing is left to tell.
      if (!seen) recorded.push(this.record(run, tool, fromComment(c), late, c.resolved));
      else if (c.resolved)
        this.change(seen, { state: "addressed", confirmedBy: "thread_resolved" }, unsettled);
    }
    for (const a of read.alerts) {
      const tool = confirmedTool(names, [a.tool]);
      if (!tool) continue;
      const seen = known.get(a.url);
      if (seen) {
        if (a.state === "open") {
          // GitHub reopened an alert it had closed (the same alert): open again, on the head it
          // was first seen on, and told of again. A person's own confirmation stands.
          this.change(
            seen,
            {
              state: openState(seen, run, late),
              confirmedBy: null,
              dismissedReason: null,
              reportedAt: null,
            },
            (x) =>
              x.state === "dismissed" ||
              (x.state === "addressed" && x.confirmedBy === "alert_fixed"),
          );
          // Raised by GitHub to high or critical while it was listed: open again on its head, so
          // the late alert run takes it (and a later list reports it again). The rise is spent
          // once acted on, or when nothing was listed to reopen; a report in flight keeps it.
          if (seen.headSha === run.headSha && this.risen.has(key(a.url))) {
            const reopened = this.change(
              seen,
              { state: "open", reportedAt: null },
              (x) => x.state === "listed_for_person" && !claims.has(x.id),
            );
            if (reopened || !claims.has(seen.id)) this.risen.delete(key(a.url));
          }
          continue;
        }
        if (a.state === "fixed")
          this.change(seen, { state: "addressed", confirmedBy: "alert_fixed" }, unsettled);
        if (a.state === "dismissed")
          this.change(
            seen,
            { state: "dismissed", dismissedReason: a.dismissedReason ?? "dismissed" },
            unsettled,
          );
        continue;
      }
      // An alert first seen fixed or dismissed was never an open finding here.
      if (a.state !== "open") continue;
      const f = this.record(run, tool, fromAlert(a), late, false);
      recorded.push(f);
      if (isHighAlert(f)) newHigh.push(f);
    }
    this.touchInBackground(run, live);
    return {
      read,
      names,
      newHigh,
      listed: recorded.filter((f) => f.state === "listed_for_person"),
    };
  }

  /** A person's confirmation (this computer only): the finding was addressed. */
  confirm(f: VerificationFinding): VerificationFinding {
    return this.change(f, { state: "addressed", confirmedBy: "person" }) ?? f;
  }

  /**
   * Outside findings of the pull request listed for a person that no report reached yet:
   * whichever run, or none, they are on. The caller makes sure no run of it is still going (that
   * run's end reports its own).
   */
  unreported(projectId: string, prNumber: number): VerificationFinding[] {
    // One a dispatched round still owns is the round's: never reported as if no round had started.
    // One listed for a person after the round is owed its report like any other.
    const carried = carriedByRounds(this.db, projectId, prNumber);
    return this.db
      .findings({ projectId, prNumber })
      .filter(
        (f) =>
          f.source === "outside_review" &&
          f.state === "listed_for_person" &&
          awaitingReport(f) &&
          !carried.has(f.id),
      );
  }

  /**
   * The project's pull requests with a finding listed for a person that no report reached yet,
   * or an open one that may still be owed its listing (a listing write refused at a run's end).
   */
  owedReports(projectId: string): number[] {
    const owed = this.db
      .findings({ projectId })
      .filter(
        (f) =>
          f.source === "outside_review" &&
          (f.state === "open" || (f.state === "listed_for_person" && awaitingReport(f))),
      );
    return [...new Set(owed.map((f) => f.prNumber))];
  }

  claimReport(findings: readonly VerificationFinding[]): ReportClaim {
    return claimReport(this.db, () => this.ports.now(), findings);
  }

  endReport(claim: ReportClaim, delivered: boolean): void {
    endReport(this.db, () => this.ports.now(), claim, delivered);
  }

  /**
   * Open findings whose lines a later head changed become `possibly_addressed`: an edit to a line
   * isn't proof of a fix, so it counts as no correction.
   */
  private async touched(run: PrRun, live: () => boolean): Promise<void> {
    const open = this.db
      .findings({ projectId: run.projectId, prNumber: run.prNumber })
      .filter(
        (f) =>
          f.source === "outside_review" &&
          touchable(f) &&
          f.path &&
          f.lines &&
          f.headSha !== run.headSha,
      );
    for (const f of open) {
      const key = `${f.id}:${run.headSha}`;
      if (this.compared.has(key)) continue;
      let patch: string | null;
      try {
        const files = await this.patches(run.projectId, f.headSha, run.headSha);
        patch = files.get(f.path as string) ?? null;
      } catch (error) {
        // Not compared: tried again on a later pass. This head's own checks and alerts go on.
        if (!live()) return;
        this.ports.log(
          `verification: #${run.prNumber}: compare a finding's lines: ${String(error)}`,
        );
        continue;
      }
      if (!live()) return;
      const lines = f.lines as { start: number; end: number };
      if (!patch || !patchTouches(patch, lines.start, lines.end)) {
        this.compared.add(key);
        continue;
      }
      // Read again first: a person may have confirmed it while GitHub answered.
      const changed = this.change(
        f,
        { state: "possibly_addressed", touchedBy: { headSha: run.headSha } },
        touchable,
      );
      // Not changed only because a report on it is still owed or in flight: not counted as
      // compared, so a pass after the report was delivered touches it (the compare is kept).
      const current = this.db
        .findings({ projectId: run.projectId, prNumber: run.prNumber })
        .find((x) => x.id === f.id);
      const waitsForReport =
        !changed &&
        current?.state === "listed_for_person" &&
        (awaitingReport(current) || claims.has(current.id));
      if (!waitsForReport) this.compared.add(key);
    }
  }

  /**
   * `touched` without holding the caller: one at a time per pull request and head. A comparison
   * that hasn't answered when the run ends is asked again by a later pass (nothing is cached
   * until it answers).
   */
  private touchInBackground(run: PrRun, live: () => boolean): void {
    const key = `${run.projectId}:${run.prNumber}:${run.headSha}`;
    if (this.touching.has(key)) return;
    this.touching.add(key);
    void this.touched(run, live)
      .catch((error: unknown) =>
        this.ports.log(`verification: #${run.prNumber}: compare lines: ${String(error)}`),
      )
      .finally(() => this.touching.delete(key));
  }

  /** Whether GitHub's current severity for the alert (else the one recorded) is high or critical. */
  isHighNow(
    f: Pick<VerificationFinding, "projectId" | "prNumber" | "source" | "severity" | "url">,
  ): boolean {
    const key = f.url ? alertKey(f.projectId, f.prNumber, f.url) : null;
    const severity = key && this.severityNow.has(key) ? this.severityNow.get(key) : f.severity;
    return isHighAlert({ source: f.source, severity: severity ?? null });
  }

  /**
   * The compare `from...to`, asked of GitHub once per repository and commit pair (a pair's
   * patches never change), however many findings it is read for. A failed read isn't kept, so a
   * later pass asks again. The oldest pairs are let go past `MAX_COMPARES`.
   */
  private async patches(
    projectId: string,
    from: string,
    to: string,
  ): Promise<Map<string, string | null>> {
    const key = `${this.ports.github.repo(projectId).fullName}:${from}...${to}`;
    const known = this.compares.get(key);
    if (known) return known;
    const files = await this.ports.github.compare(projectId, from, to);
    this.compares.set(key, files);
    for (const old of this.compares.keys()) {
      if (this.compares.size <= MAX_COMPARES) break;
      this.compares.delete(old);
    }
    return files;
  }

  /** Findings no round or run will carry (a late high alert with no alert run): listed for a person. */
  list(findings: readonly VerificationFinding[]): VerificationFinding[] {
    return findings.flatMap(
      (f) => this.change(f, { state: "listed_for_person" }, (x) => x.state === "open") ?? [],
    );
  }

  /** Open findings of a run that no round carries: listed for a person. */
  listForPerson(run: PrRun): VerificationFinding[] {
    return this.list(
      this.db
        .findings({ projectId: run.projectId, prNumber: run.prNumber })
        .filter((f) => f.source === "outside_review" && f.runId === run.id && f.state === "open"),
    );
  }

  private record(
    run: PrRun,
    tool: string,
    f: Pick<
      VerificationFinding,
      "ruleId" | "severity" | "cause" | "path" | "lines" | "text" | "url"
    > & {
      commit: string | null;
    },
    late: boolean,
    resolved: boolean,
  ): VerificationFinding {
    const headSha = f.commit ?? run.headSha;
    const at = this.ports.now().toISOString();
    // A finding on an older commit belongs to the pull request, not to this run's head.
    const runId = headSha === run.headSha ? run.id : null;
    const finding: VerificationFinding = {
      id: randomUUID(),
      projectId: run.projectId,
      origin: "verification",
      prNumber: run.prNumber,
      runId,
      headSha,
      source: "outside_review",
      tool,
      ruleId: f.ruleId,
      severity: f.severity,
      cause: f.cause,
      path: f.path,
      lines: f.lines,
      text: f.text.slice(0, 500),
      url: f.url,
      state: resolved ? "addressed" : openState({ headSha, severity: f.severity }, run, late),
      touchedBy: null,
      confirmedBy: resolved ? "thread_resolved" : null,
      dismissedReason: null,
      reportedAt: null,
      at,
    };
    this.db.append({ projectId: run.projectId, at, kind: "finding.recorded", payload: finding });
    return finding;
  }

  private change(
    f: VerificationFinding,
    patch: FindingPatch,
    when?: (current: VerificationFinding) => boolean,
  ): VerificationFinding | null {
    return changeFinding(this.db, () => this.ports.now(), f, patch, when);
  }
}

const span = (start: number | null, end: number | null) => {
  const s = start ?? end;
  const e = end ?? start;
  return s && e ? { start: Math.min(s, e), end: Math.max(s, e) } : null;
};

function fromComment(c: OutsideComment) {
  return {
    ruleId: null,
    severity: null,
    cause: "other" as const,
    path: c.path,
    lines: span(c.startLine, c.line),
    text: c.text,
    url: c.url,
    commit: c.commit,
  };
}

function fromAlert(a: OutsideAlert) {
  return {
    ruleId: a.ruleId,
    severity: a.severity,
    cause: alertCause(a.tags, a.severity),
    path: a.path,
    lines: span(a.startLine, a.endLine),
    text: a.text,
    url: a.url,
    commit: a.commit,
  };
}
