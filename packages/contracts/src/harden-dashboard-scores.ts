import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * The Dashboard's scores and trend (`docs/codeharden-dashboard.md`). A fork-only feature: the
 * shapes the server sends and the page draws, and the colour bands both gauges share.
 */

/** The two scores an item that is a merge decision gets. */
export const DashboardScoreKind = z.enum(["confidence", "risk"]);
export type DashboardScoreKind = z.infer<typeof DashboardScoreKind>;

/** How far the model may move a score, either way (`docs/codeharden-dashboard.md`, "The model's band"). */
export const DASHBOARD_MODEL_BAND = 15;

/** One factor of a score's deterministic base: what it is and how many points it gave. */
export const DashboardScoreFactor = z.object({
  /** Stable id, e.g. `checks_passed`, `size_large`. */
  id: z.string().min(1).max(60),
  /** What it is, for the breakdown: "6 of 6 checks passed". */
  label: z.string().max(200),
  points: z.int().min(-100).max(100),
});
export type DashboardScoreFactor = z.infer<typeof DashboardScoreFactor>;

/**
 * A hard cap set by code after the model: confidence at most `limit`, or risk at least `limit`.
 * `applied` says whether it changed the value (a cap above the value does nothing).
 */
export const DashboardScoreCap = z.object({
  id: z.string().min(1).max(60),
  label: z.string().max(200),
  limit: z.int().min(0).max(100),
  applied: z.boolean(),
});
export type DashboardScoreCap = z.infer<typeof DashboardScoreCap>;

/** A score and everything that made it, for the gauge and its breakdown. */
export const DashboardScore = z.object({
  /** What the gauge shows, 0-100. */
  value: z.int().min(0).max(100),
  /** The deterministic part, from facts only, clamped to 0-100. */
  base: z.int().min(0).max(100),
  /** The model's adjustment, within `DASHBOARD_MODEL_BAND`; 0 without a model. */
  modelDelta: z.int().min(-DASHBOARD_MODEL_BAND).max(DASHBOARD_MODEL_BAND),
  factors: z.array(DashboardScoreFactor),
  caps: z.array(DashboardScoreCap),
  /** The model's reasons (redacted), or why there are none. */
  modelNote: z.string().max(600).nullable(),
});
export type DashboardScore = z.infer<typeof DashboardScore>;

/**
 * The colour bands, from safest to least safe. Colour always means "how safe": for risk a low
 * value is safe, for merge confidence a high value is.
 */
export const DashboardBand = z.enum(["blue", "green", "yellow", "orange", "red"]);
export type DashboardBand = z.infer<typeof DashboardBand>;

const BANDS: readonly DashboardBand[] = DashboardBand.options;

const CONFIDENCE_WORDS: Record<DashboardBand, string> = {
  blue: "Confident",
  green: "Fairly confident",
  yellow: "Unsure",
  orange: "Doubtful",
  red: "Not confident",
};
const RISK_WORDS: Record<DashboardBand, string> = {
  blue: "Low risk",
  green: "Modest risk",
  yellow: "Medium risk",
  orange: "High risk",
  red: "Very high risk",
};

/**
 * The band of a score: risk 0-19 blue, 20-39 green, 40-59 yellow, 60-79 orange, 80-100 red;
 * confidence the other way round (80-100 blue ... 0-19 red).
 */
export function dashboardBand(kind: DashboardScoreKind, value: number): DashboardBand {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  // How many 20-point steps away from the safe end: risk counts up from 0, confidence down from 100.
  const steps = kind === "risk" ? Math.floor(v / 20) : Math.floor((119 - v) / 20) - 1;
  return BANDS[Math.max(0, Math.min(4, steps))] ?? "red";
}

/** The word under a gauge: "Confident", "Low risk", ... */
export function dashboardBandWord(kind: DashboardScoreKind, value: number): string {
  const band = dashboardBand(kind, value);
  return kind === "risk" ? RISK_WORDS[band] : CONFIDENCE_WORDS[band];
}

// ---------------------------------------------------------------- the trend

/** What the trend strip counts. */
export const DashboardMeasure = z.enum(["openPrs", "issues", "blockers", "questions", "approvals"]);
export type DashboardMeasure = z.infer<typeof DashboardMeasure>;

/**
 * One definition per measure, the same on derived and snapshot days (both read only what the
 * event log can tell): open pull requests that aren't drafts, open GitHub issues, inbox items
 * that block (`inboxMeasure`), open questions and open approvals.
 */
export const DASHBOARD_MEASURE_LABELS: Record<DashboardMeasure, string> = {
  openPrs: "Open PRs",
  issues: "Open issues",
  // Not the project line's "Blockers" (every blocking row that needs you, which the event log
  // can't replay): the inbox's blocking notices, which it can. A name of its own, one meaning.
  blockers: "Inbox blockers",
  questions: "Questions",
  approvals: "Approvals",
};

/** What each measure counts, for its tooltip. */
export const DASHBOARD_MEASURE_HINTS: Record<DashboardMeasure, string> = {
  openPrs: "Open pull requests that aren't drafts, each day.",
  issues: "Open GitHub issues, each day.",
  blockers:
    "Inbox notices that block work: failed runs and cleanups, items waiting on an answer, high-priority ones that need you. Not the project line's Blockers, which counts every blocking row that needs you now and has no history.",
  questions: "Agents' questions open in the inbox, each day.",
  approvals: "Approval requests open in the inbox, each day.",
};

/** The ranges the strip offers, in days. */
export const DashboardHistoryDays = z.union([z.literal(7), z.literal(30), z.literal(90)]);
export type DashboardHistoryDays = z.infer<typeof DashboardHistoryDays>;

export const DashboardHistoryQuery = z.object({
  days: z.coerce.number().pipe(DashboardHistoryDays).default(30),
});
export type DashboardHistoryQuery = z.infer<typeof DashboardHistoryQuery>;

/** Where a day's figures came from: a stored snapshot, the event log, or nothing (a gap). */
export const DashboardDaySource = z.enum(["snapshot", "derived", "none"]);
export type DashboardDaySource = z.infer<typeof DashboardDaySource>;

/** One project's counts per day, oldest first; null is a gap (nothing known that day). */
export const DashboardSeries = z.object({
  projectId: Id,
  values: z.record(DashboardMeasure, z.array(z.int().nonnegative().nullable())),
  sources: z.array(DashboardDaySource),
});
export type DashboardSeries = z.infer<typeof DashboardSeries>;

/** `GET /api/harden/dashboard/history`: local days, oldest first, and a series per project. */
export const DashboardHistory = z.object({
  days: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  series: z.array(DashboardSeries),
  /** The first day a snapshot was recorded. */
  firstSnapshotDay: z.string().nullable(),
  generatedAt: Timestamp,
});
export type DashboardHistory = z.infer<typeof DashboardHistory>;
