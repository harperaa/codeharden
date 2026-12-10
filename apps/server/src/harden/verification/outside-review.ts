import { randomUUID } from "node:crypto";
import type { VerificationCause, VerificationFinding } from "@codeden/contracts";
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

/** A code scanner alert whose rule is `high` or `critical`. */
export function isHighAlert(f: Pick<VerificationFinding, "source" | "severity">): boolean {
  return f.source === "outside_review" && HIGH.has((f.severity ?? "").toLowerCase());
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

export class OutsideReview {
  /** Compares already made, by `<finding>:<head>`: each is asked once. */
  private readonly compared = new Set<string>();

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
   * nothing more is recorded, so nothing of the old record lands in a new file.
   */
  async sync(
    run: PrRun,
    names: readonly string[],
    late: boolean,
    live: () => boolean = () => true,
  ): Promise<{ read: OutsideRead; newHigh: VerificationFinding[]; listed: VerificationFinding[] }> {
    const none = { read: { comments: [], alerts: [] }, newHigh: [], listed: [] };
    if (names.length === 0) return none;
    const read = await this.ports.github.outside(run.projectId, run.prNumber);
    if (!live()) return none;
    const known = new Map(
      this.db
        .findings({ projectId: run.projectId, prNumber: run.prNumber })
        .filter((f) => f.source === "outside_review" && f.url)
        .map((f) => [f.url as string, f]),
    );
    const newHigh: VerificationFinding[] = [];
    const recorded: VerificationFinding[] = [];
    for (const c of read.comments) {
      const tool = confirmedTool(names, [c.author]);
      if (!tool) continue;
      const seen = known.get(c.url);
      if (!seen) recorded.push(this.record(run, tool, fromComment(c), late));
      else if (c.resolved && !settled(seen))
        this.change(seen, { state: "addressed", confirmedBy: "thread_resolved" });
    }
    for (const a of read.alerts) {
      const tool = confirmedTool(names, [a.tool]);
      if (!tool) continue;
      const seen = known.get(a.url);
      if (seen) {
        if (settled(seen)) continue;
        if (a.state === "fixed")
          this.change(seen, { state: "addressed", confirmedBy: "alert_fixed" });
        if (a.state === "dismissed")
          this.change(seen, {
            state: "dismissed",
            dismissedReason: a.dismissedReason ?? "dismissed",
          });
        continue;
      }
      // An alert first seen fixed or dismissed was never an open finding here.
      if (a.state !== "open") continue;
      const f = this.record(run, tool, fromAlert(a), late);
      recorded.push(f);
      if (isHighAlert(f)) newHigh.push(f);
    }
    await this.touched(run, live);
    return {
      read,
      newHigh,
      listed: recorded.filter((f) => f.state === "listed_for_person"),
    };
  }

  /** A person's confirmation (this computer only): the finding was addressed. */
  confirm(f: VerificationFinding): VerificationFinding {
    return this.change(f, { state: "addressed", confirmedBy: "person" });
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
          (f.state === "open" || f.state === "listed_for_person") &&
          f.path &&
          f.lines &&
          f.headSha !== run.headSha,
      );
    for (const f of open) {
      const key = `${f.id}:${run.headSha}`;
      if (this.compared.has(key)) continue;
      const patch = await this.ports.github.comparePatch(
        run.projectId,
        f.headSha,
        run.headSha,
        f.path as string,
      );
      if (!live()) return;
      this.compared.add(key);
      const lines = f.lines as { start: number; end: number };
      if (patch && patchTouches(patch, lines.start, lines.end)) {
        this.change(f, { state: "possibly_addressed", touchedBy: { headSha: run.headSha } });
      }
    }
  }

  /** Findings no round or run will carry (a late high alert with no alert run): listed for a person. */
  list(findings: readonly VerificationFinding[]): VerificationFinding[] {
    return findings
      .filter((f) => f.state === "open")
      .map((f) => this.change(f, { state: "listed_for_person" }));
  }

  /** Open findings of a run that no round carries: listed for a person. */
  listForPerson(run: PrRun): VerificationFinding[] {
    return this.db
      .findings({ projectId: run.projectId, prNumber: run.prNumber })
      .filter((f) => f.source === "outside_review" && f.runId === run.id && f.state === "open")
      .map((f) => this.change(f, { state: "listed_for_person" }));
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
  ): VerificationFinding {
    const headSha = f.commit ?? run.headSha;
    const at = this.ports.now().toISOString();
    const finding: VerificationFinding = {
      id: randomUUID(),
      projectId: run.projectId,
      origin: "verification",
      prNumber: run.prNumber,
      // A finding on an older commit belongs to the pull request, not to this run's head.
      runId: headSha === run.headSha ? run.id : null,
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
      // A late finding never starts a round: it is listed for a person (a high alert's run aside).
      state:
        late && !isHighAlert({ source: "outside_review", severity: f.severity })
          ? "listed_for_person"
          : "open",
      touchedBy: null,
      confirmedBy: null,
      dismissedReason: null,
      at,
    };
    this.db.append({ projectId: run.projectId, at, kind: "finding.recorded", payload: finding });
    return finding;
  }

  private change(
    f: VerificationFinding,
    patch: Partial<
      Pick<VerificationFinding, "state" | "touchedBy" | "confirmedBy" | "dismissedReason">
    >,
  ): VerificationFinding {
    const next = { ...f, ...patch };
    this.db.append({
      projectId: f.projectId,
      at: this.ports.now().toISOString(),
      kind: "finding.changed",
      payload: next,
    });
    return next;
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
