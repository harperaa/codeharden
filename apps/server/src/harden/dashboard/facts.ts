import { createHash } from "node:crypto";
import {
  type DashboardItemState,
  type DashboardPrFacts,
  type GithubCheck,
  type GithubPr,
  redactSecrets,
} from "@codeden/contracts";
import { hasWriteAccess, isTrustedAuthor } from "../../services/factory/trust";
import type { DashboardFactoryView } from "./deps";
import { protectedPaths, sensitiveAreas, testShape } from "./sensitive";
import type { StoredFiles } from "./store";

/**
 * The facts a pull request's scores are made from (`docs/codeharden-dashboard.md`, "Facts the
 * base reads"): only what the server reads itself. The pull request's title, body, comments,
 * commit messages and review bodies are never read here, so no text in them can move a score's
 * base.
 */
export interface PrFacts {
  /** What the page shows (`DashboardPrFacts`), its text redacted. */
  shown: DashboardPrFacts;
  /** An upstream sync (`isSyncPr`): the owner decides, never a plain merge. */
  sync: boolean;
  /** A linked issue carries the hold label. */
  held: boolean;
  trustedAuthor: boolean;
  /** Approved only by people without write access. */
  approvedByOthersOnly: boolean;
  /** The changed files were read for this head. */
  filesRead: boolean;
  /** More paths than were kept: a protected path past the cut can't be ruled out. */
  truncated: boolean;
  /** More than 50 files, or more paths than were kept. */
  manyFiles: boolean;
  tests: number;
  source: number;
  docsOnly: boolean;
  /** How many sensitive areas (by label, `shown.sensitive`). */
  sensitiveCount: number;
  recentReverts: number;
  ageDays: number | null;
  staleDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The status the sync rule reports on every pull request into the working branch. */
export const SYNC_QUARANTINE_CHECK = "Sync quarantine";

/**
 * Is this an upstream-sync pull request? Any of: a `sync/` head branch, a title naming an
 * upstream sync, a `sync-*` label (read with the head's files), or the "Sync quarantine" status
 * reporting anything but a pass (the rule applies to it and isn't met). The rule covers every
 * pull request that brings upstream commits, whatever its branch is called.
 */
export function isSyncPr(
  pr: Pick<GithubPr, "headBranch" | "title"> & { checks?: { checks: GithubCheck[] } },
  labels: readonly string[] = [],
): boolean {
  if (pr.headBranch.startsWith("sync/") || /\bupstream[- ]sync\b/i.test(pr.title)) return true;
  if (labels.some((l) => l.toLowerCase().startsWith("sync-"))) return true;
  return (pr.checks?.checks ?? []).some(
    (c) =>
      c.name === SYNC_QUARANTINE_CHECK &&
      c.status === "completed" &&
      c.conclusion !== null &&
      c.conclusion !== "success" &&
      c.conclusion !== "neutral" &&
      c.conclusion !== "skipped",
  );
}

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);

/**
 * The head's checks as the dashboard counts them. Only a real success is a pass: a skipped or
 * neutral check ran nothing that verified the change, so it is neither passed nor failed, and a
 * pull request whose checks were all skipped has no passed check (no "checks passed", never
 * Ready, the missing-checks cap applies). Without a list, the summary's counts are all there is.
 */
export function countChecks(checks: GithubPr["checks"]): DashboardPrFacts["checks"] {
  if (checks.checks.length === 0) {
    return {
      total: checks.total,
      passed: checks.passed,
      failed: checks.failed,
      pending: checks.pending,
      skipped: 0,
    };
  }
  const out = { total: checks.checks.length, passed: 0, failed: 0, pending: 0, skipped: 0 };
  for (const c of checks.checks) {
    if (c.status !== "completed" || c.conclusion === null) out.pending++;
    else if (c.conclusion === "success") out.passed++;
    else if (FAILED.has(c.conclusion)) out.failed++;
    else out.skipped++;
  }
  return out;
}

/** The latest verdict of each reviewer, ignoring comments and dismissed reviews. */
function latestVerdicts(pr: GithubPr): GithubPr["reviews"] {
  const byAuthor = new Map<string, GithubPr["reviews"][number]>();
  for (const review of pr.reviews) {
    if (review.state !== "approved" && review.state !== "changes_requested") continue;
    byAuthor.set((review.author ?? review.id).toLowerCase(), review);
  }
  return [...byAuthor.values()];
}

/** Text others wrote (a branch, a login, a check's name), as the page may show it. */
const shownText = (text: string, max = 200) => redactSecrets(text).slice(0, max);

/**
 * What a merge is decided on, hashed: the head, the checks as counted, the failing checks, the
 * review state and approvals, and mergeability. The scores are made for this head (`head`), so
 * the same hash means the person saw the same facts and scores' basis.
 */
export function prFingerprint(s: Omit<DashboardPrFacts, "fingerprint">): string {
  const basis = [
    s.headSha,
    s.checks.total,
    s.checks.passed,
    s.checks.failed,
    s.checks.pending,
    s.checks.skipped ?? 0,
    s.failingChecks,
    s.reviewDecision,
    s.approvals,
    s.mergeable,
    s.draft,
  ];
  return createHash("sha256").update(JSON.stringify(basis)).digest("hex").slice(0, 32);
}

export function prFacts(input: {
  pr: GithubPr;
  files: StoredFiles | null;
  factory: DashboardFactoryView;
  trusted: ReadonlySet<string>;
  now: Date;
}): PrFacts {
  const { pr, files, factory, now } = input;
  const verdicts = latestVerdicts(pr);
  const approvals = verdicts.filter(
    (r) => r.state === "approved" && hasWriteAccess(r.authorAssociation),
  ).length;
  const anyApproval = verdicts.some((r) => r.state === "approved");
  const paths = files?.paths ?? [];
  const sensitive = files ? sensitiveAreas(paths) : [];
  const protectedHits = files ? protectedPaths(paths, factory.protectedPaths) : [];
  const shape = testShape(paths);
  const opened = pr.createdAt ? Date.parse(pr.createdAt) : null;
  const shown: Omit<DashboardPrFacts, "fingerprint"> = {
    number: pr.number,
    url: pr.url,
    headSha: pr.headSha,
    headBranch: shownText(pr.headBranch),
    baseBranch: shownText(pr.baseBranch),
    author: pr.author === null ? null : shownText(pr.author, 100),
    draft: pr.state === "draft",
    checks: countChecks(pr.checks),
    failingChecks: pr.checks.checks
      .filter((c) => c.status === "completed" && c.conclusion !== null && FAILED.has(c.conclusion))
      .map((c) => shownText(c.name))
      .slice(0, 20),
    reviewDecision: pr.reviewDecision,
    approvals,
    mergeable: pr.mergeable,
    additions: files?.additions ?? null,
    deletions: files?.deletions ?? null,
    changedFiles: files?.changedFiles ?? null,
    sensitive,
    protectedPaths: protectedHits.slice(0, 10).map((p) => shownText(p, 300)),
    openedAt: pr.createdAt,
  };
  return {
    shown: { ...shown, fingerprint: prFingerprint(shown) },
    sync: isSyncPr(pr, files?.labels ?? []),
    held: pr.linkedIssues.some((n) => factory.heldIssueNumbers.has(n)),
    trustedAuthor: isTrustedAuthor(pr.author, input.trusted),
    approvedByOthersOnly: anyApproval && approvals === 0,
    filesRead: files !== null,
    truncated: files?.truncated ?? false,
    manyFiles: (files?.changedFiles ?? 0) > 50 || (files?.truncated ?? false),
    tests: shape.tests,
    source: shape.source,
    docsOnly: shape.docsOnly,
    sensitiveCount: sensitive.length,
    recentReverts: factory.recentReverts,
    ageDays: opened === null ? null : Math.max(0, (now.getTime() - opened) / DAY_MS),
    staleDays: Math.max(0, (now.getTime() - Date.parse(pr.updatedAt)) / DAY_MS),
  };
}

/** Where a pull request stands, most pressing first. */
export function prState(f: PrFacts, factoryWorking: boolean): DashboardItemState {
  const s = f.shown;
  if (s.draft) return "draft";
  // The factory is still on it (building, verifying, watching): a failing check, a conflict or
  // requested changes are what it is working through, not yet a person's (the factory raises its
  // own need when it stops). The row's chips still show them.
  if (factoryWorking) return "in_progress";
  if (s.mergeable === "conflicting") return "conflicts";
  if (s.checks.failed > 0) return "failing";
  if (s.reviewDecision === "changes_requested") return "changes_requested";
  if (s.checks.pending > 0) return "checks_pending";
  if (s.reviewDecision === "review_required") return "review_required";
  // Ready only with at least one check that really succeeded (skipped and neutral ones don't
  // count) and a clean merge GitHub has confirmed; otherwise it waits on a person to look.
  if (s.checks.passed === 0 || s.mergeable !== "mergeable") return "waiting";
  return "ready";
}

/**
 * Whether a pull request waits on a person: a sync always does (the owner's decision); a draft or
 * one the factory is still working on doesn't; otherwise one that is ready, needs a review, has
 * changes requested, a failing check or conflicts, or that nothing verified, does. Checks still
 * running wait on CI.
 */
export function prNeedsYou(f: PrFacts, state: DashboardItemState): boolean {
  if (f.sync) return true;
  return (
    state === "ready" ||
    state === "waiting" ||
    state === "review_required" ||
    state === "changes_requested" ||
    state === "failing" ||
    state === "conflicts"
  );
}
