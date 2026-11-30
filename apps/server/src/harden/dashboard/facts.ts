import type { DashboardItemState, DashboardPrFacts, GithubPr } from "@codeden/contracts";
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
  /** What the page shows (`DashboardPrFacts`). */
  shown: DashboardPrFacts;
  /** Head branch `sync/…`: an upstream sync. */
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

/** Is this an upstream-sync pull request? Only the branch decides; a title can only add caution. */
export function isSyncPr(pr: Pick<GithubPr, "headBranch" | "title">): boolean {
  return pr.headBranch.startsWith("sync/") || /\bupstream[- ]sync\b/i.test(pr.title);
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
  return {
    shown: {
      number: pr.number,
      url: pr.url,
      headSha: pr.headSha,
      headBranch: pr.headBranch,
      baseBranch: pr.baseBranch,
      author: pr.author,
      draft: pr.state === "draft",
      checks: {
        total: pr.checks.total,
        passed: pr.checks.passed,
        failed: pr.checks.failed,
        pending: pr.checks.pending,
      },
      failingChecks: pr.checks.checks
        .filter(
          (c) =>
            c.conclusion === "failure" ||
            c.conclusion === "timed_out" ||
            c.conclusion === "cancelled",
        )
        .map((c) => c.name)
        .slice(0, 20),
      reviewDecision: pr.reviewDecision,
      approvals,
      mergeable: pr.mergeable,
      additions: files?.additions ?? null,
      deletions: files?.deletions ?? null,
      changedFiles: files?.changedFiles ?? null,
      sensitive,
      protectedPaths: protectedHits.slice(0, 10),
      openedAt: pr.createdAt,
    },
    sync: isSyncPr(pr),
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
  // Ready only with checks that ran and passed and a clean merge GitHub has confirmed; without
  // either it waits on a person to look, never offered as a one-click merge.
  if (s.checks.total === 0 || s.mergeable !== "mergeable") return "waiting";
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
