import {
  DASHBOARD_MODEL_BAND,
  type DashboardScore,
  type DashboardScoreCap,
  type DashboardScoreFactor,
} from "@codeden/contracts";
import type { PrFacts } from "./facts";

/**
 * Merge confidence and risk (`docs/codeharden-dashboard.md`, "The scoring model"): a base from
 * facts only, the model's adjustment within ±`DASHBOARD_MODEL_BAND`, then hard caps set by code.
 * Pure: the same facts and model answer always give the same scores.
 */

export const CONFIDENCE_START = 30;
export const RISK_START = 20;

/** The model's adjustment, already parsed; null when no model answered. */
export interface ModelAdjust {
  confidenceDelta: number;
  riskDelta: number;
  note: string | null;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));
const lines = (f: PrFacts) => (f.shown.additions ?? 0) + (f.shown.deletions ?? 0);

/** The size band: 0 small (≤200), 1 (≤800), 2 (≤2000), 3 larger; null before the files are read. */
function sizeBand(f: PrFacts): 0 | 1 | 2 | 3 | null {
  if (!f.filesRead) return null;
  const n = lines(f);
  return n <= 200 ? 0 : n <= 800 ? 1 : n <= 2000 ? 2 : 3;
}

export function confidenceFactors(f: PrFacts): DashboardScoreFactor[] {
  const out: DashboardScoreFactor[] = [];
  const add = (id: string, label: string, points: number) => {
    if (
      points !== 0 ||
      id === "checks_pending" ||
      id === "review_none" ||
      id === "mergeable_unknown"
    ) {
      out.push({ id, label, points });
    }
  };
  const c = f.shown.checks;
  const skipped = c.skipped ?? 0;
  if (c.failed > 0) add("checks_failed", `${c.failed} of ${c.total} checks failed`, -30);
  else if (c.pending > 0)
    add("checks_pending", `${c.pending} of ${c.total} checks still running`, 0);
  else if (c.passed === 0)
    // Skipped and neutral checks verified nothing: no pass, as if none ran.
    add(
      "checks_none",
      c.total === 0 ? "No checks ran" : `No check passed (${skipped} skipped or neutral)`,
      -10,
    );
  else
    add(
      "checks_passed",
      `${c.passed} of ${c.total} checks passed${skipped ? ` (${skipped} skipped or neutral)` : ""}`,
      25,
    );

  if (f.shown.reviewDecision === "changes_requested")
    add("review_changes", "Changes requested", -30);
  else if (f.shown.approvals > 0)
    add("review_approved", "Approved by someone with write access", 20);
  else if (f.approvedByOthersOnly)
    add("review_others", "Approved only by people without write access", 5);
  else add("review_none", "No approving review", 0);

  if (f.shown.mergeable === "conflicting") add("conflicts", "Conflicts with its base", -25);
  else if (f.shown.mergeable === "mergeable") add("mergeable", "Mergeable", 10);
  else add("mergeable_unknown", "GitHub hasn't said whether it merges cleanly", 0);

  const size = sizeBand(f);
  if (size === null) add("size_unknown", "Changed files not read yet", -5);
  else add(`size_${size}`, `${lines(f)} lines changed`, [10, 0, -10, -20][size] ?? 0);

  if (f.filesRead) {
    if (f.docsOnly) add("docs_only", "Documentation only", 10);
    else if (f.source > 0 && f.tests > 0) add("tests", "Source changes come with tests", 10);
    else if (f.source > 0) add("no_tests", "Source changes without tests", -10);
  }
  const areas = Math.min(3, f.sensitiveCount);
  if (areas > 0)
    add("sensitive", `Touches ${f.shown.sensitive.slice(0, 3).join(", ")}`, -8 * areas);
  add(
    f.trustedAuthor ? "author_trusted" : "author_untrusted",
    f.trustedAuthor ? "Author is trusted" : `Author ${f.shown.author ?? "unknown"} is not trusted`,
    f.trustedAuthor ? 10 : -20,
  );
  const reverts = Math.min(3, f.recentReverts);
  if (reverts > 0)
    add("reverts", `${f.recentReverts} revert(s) in this project in 30 days`, -5 * reverts);
  if (f.ageDays !== null && f.ageDays > 14) add("old", `Open ${Math.floor(f.ageDays)} days`, -5);
  if (f.staleDays > 7) add("stale", `No update in ${Math.floor(f.staleDays)} days`, -5);
  return out;
}

export function riskFactors(f: PrFacts): DashboardScoreFactor[] {
  const out: DashboardScoreFactor[] = [];
  const add = (id: string, label: string, points: number) => {
    if (points !== 0) out.push({ id, label, points });
  };
  const size = sizeBand(f);
  if (size === null) add("size_unknown", "Changed files not read yet", 10);
  else add(`size_${size}`, `${lines(f)} lines changed`, [0, 10, 20, 30][size] ?? 0);
  if (f.manyFiles) add("many_files", `${f.shown.changedFiles ?? "Many"} files changed`, 10);
  const areas = Math.min(3, f.sensitiveCount);
  if (areas > 0)
    add("sensitive", `Touches ${f.shown.sensitive.slice(0, 3).join(", ")}`, 12 * areas);
  if (f.shown.protectedPaths.length > 0) add("protected", "Changes a protected path", 20);
  if (f.filesRead && !f.docsOnly && f.source > 0 && f.tests === 0) {
    add("no_tests", "Source changes without tests", 10);
  }
  if (f.filesRead && f.docsOnly) add("docs_only", "Documentation only", -15);
  if (!f.trustedAuthor) add("author_untrusted", "Author is not trusted", 15);
  if (f.shown.checks.failed > 0) add("checks_failed", "A check failed", 10);
  if (f.shown.mergeable === "conflicting") add("conflicts", "Conflicts with its base", 5);
  const reverts = Math.min(3, f.recentReverts);
  if (reverts > 0)
    add("reverts", `${f.recentReverts} revert(s) in this project in 30 days`, 5 * reverts);
  return out;
}

interface Cap {
  id: string;
  label: string;
  when: (f: PrFacts) => boolean;
  /** Confidence at most this. */
  confidence?: number;
  /** Risk at least this. */
  risk?: number;
}

/** The hard caps, applied after the model (`docs/codeharden-dashboard.md`, "Hard caps"). */
export const CAPS: readonly Cap[] = [
  {
    id: "sync",
    label: "An upstream-sync pull request: the owner decides",
    when: (f) => f.sync,
    confidence: 10,
    risk: 80,
  },
  { id: "draft", label: "A draft", when: (f) => f.shown.draft, confidence: 10 },
  { id: "hold", label: "A linked issue is on hold", when: (f) => f.held, confidence: 10, risk: 70 },
  {
    id: "failing",
    label: "A check failed",
    when: (f) => f.shown.checks.failed > 0,
    confidence: 20,
    risk: 60,
  },
  {
    id: "changes_requested",
    label: "Changes were requested",
    when: (f) => f.shown.reviewDecision === "changes_requested",
    confidence: 15,
    risk: 55,
  },
  {
    id: "conflicts",
    label: "Conflicts",
    when: (f) => f.shown.mergeable === "conflicting",
    confidence: 15,
    risk: 50,
  },
  {
    id: "untrusted",
    label: "The author is not trusted",
    when: (f) => !f.trustedAuthor,
    confidence: 25,
    risk: 65,
  },
  {
    id: "protected",
    label: "Changes a protected path",
    when: (f) => f.shown.protectedPaths.length > 0,
    confidence: 30,
    risk: 70,
  },
  {
    id: "checks_missing",
    label: "No check passed, or checks still running",
    when: (f) => f.shown.checks.passed === 0 || f.shown.checks.pending > 0,
    confidence: 40,
  },
  {
    id: "files_unread",
    label: "Changed files not read yet",
    when: (f) => !f.filesRead,
    confidence: 50,
  },
  {
    id: "files_truncated",
    label: "More files than were read: a protected path can't be ruled out",
    when: (f) => f.truncated,
    confidence: 30,
    risk: 70,
  },
];

/** Keep a model delta inside the band; anything that isn't a finite number counts as 0. */
export function bandDelta(delta: unknown): number {
  if (typeof delta !== "number" || !Number.isFinite(delta)) return 0;
  return clamp(delta, -DASHBOARD_MODEL_BAND, DASHBOARD_MODEL_BAND);
}

function build(
  kind: "confidence" | "risk",
  start: number,
  factors: DashboardScoreFactor[],
  f: PrFacts,
  model: ModelAdjust | null,
): DashboardScore {
  const base = clamp(start + factors.reduce((sum, x) => sum + x.points, 0), 0, 100);
  const modelDelta = model
    ? bandDelta(kind === "confidence" ? model.confidenceDelta : model.riskDelta)
    : 0;
  let value = clamp(base + modelDelta, 0, 100);
  const caps: DashboardScoreCap[] = [];
  for (const cap of CAPS) {
    const limit = kind === "confidence" ? cap.confidence : cap.risk;
    if (limit === undefined || !cap.when(f)) continue;
    const applied = kind === "confidence" ? value > limit : value < limit;
    if (applied) value = limit;
    caps.push({ id: cap.id, label: cap.label, limit, applied });
  }
  return {
    value,
    base,
    modelDelta,
    factors: [{ id: "start", label: "Starting point", points: start }, ...factors],
    caps,
    modelNote: model ? model.note : "No model adjustment: the brief was written from the facts.",
  };
}

/** Both scores of a pull request. */
export function scorePr(
  f: PrFacts,
  model: ModelAdjust | null,
): { confidence: DashboardScore; risk: DashboardScore } {
  return {
    confidence: build("confidence", CONFIDENCE_START, confidenceFactors(f), f, model),
    risk: build("risk", RISK_START, riskFactors(f), f, model),
  };
}
